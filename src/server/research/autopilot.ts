import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { companies, markets, researchRules, researchRuns } from "../db/schema";
import {
  DEFAULT_LEAD_AUTOPILOT_CONFIG,
  normalizeLeadAutopilotConfig,
  type CallerAutopilotTarget,
  type LeadAutopilotConfig,
} from "../domain/autopilot";
import { POST_APPROVAL } from "../domain/lifecycle";
import { isCleanStagingReviewLead, passesLeadRowGate, resolveGate } from "../domain/gate";
import type { RuleConfig } from "../domain/rules";
import { approveCompaniesBatch } from "../repo/approvals";
import { audit } from "../repo/audit";
import { createNotification } from "../repo/notifications";
import { loadLeadRows } from "../repo/queue";
import { getDefaultRule } from "../repo/rules";
import { getSetting, setSetting } from "../repo/settings";
import { listTeamMembers } from "../repo/team";
import { createResearchRun, executeRun } from "./runner";

const AUTOPILOT_SETTING_KEY = "lead_autopilot_config";

export interface CallerQueueSnapshot {
  memberId: string;
  memberName: string;
  role: string;
  freshCount: number;
  activePipelineCount: number;
  allowedNicheIds: string[];
  nicheScope: "ALL" | "SELECTED";
  targetConfig: CallerAutopilotTarget | null;
}

export interface AutopilotDashboardSnapshot {
  config: LeadAutopilotConfig;
  callers: CallerQueueSnapshot[];
  activeRunningMarketIds: string[];
}

export async function getLeadAutopilotConfig(db: Db): Promise<LeadAutopilotConfig> {
  const raw = await getSetting(db, AUTOPILOT_SETTING_KEY);
  return normalizeLeadAutopilotConfig(raw ?? DEFAULT_LEAD_AUTOPILOT_CONFIG);
}

export async function saveLeadAutopilotConfig(
  db: Db,
  configIn: LeadAutopilotConfig,
  actor: string
): Promise<LeadAutopilotConfig> {
  const existing = await getLeadAutopilotConfig(db);
  const existingMap = new Map(existing.targets.map((t) => [t.memberId, t]));
  const clean = normalizeLeadAutopilotConfig(configIn);
  clean.targets = clean.targets.map((t) => {
    const prev = existingMap.get(t.memberId);
    if (!prev) return { ...t, cycleTargetMet: false };
    const reEnabledOrRaised =
      (!prev.enabled && t.enabled) ||
      (!existing.masterEnabled && clean.masterEnabled && t.enabled) ||
      t.targetBatchCount > prev.targetBatchCount;
    return {
      ...t,
      cycleTargetMet: reEnabledOrRaised ? false : Boolean(prev.cycleTargetMet),
      lastTriggeredAt: t.lastTriggeredAt || prev.lastTriggeredAt || null,
      lastRunId: t.lastRunId || prev.lastRunId || null,
      lastStatus: t.lastStatus && t.lastStatus !== "IDLE" ? t.lastStatus : prev.lastStatus || "IDLE",
      lastMessage: t.lastMessage || prev.lastMessage || null,
    };
  });
  await setSetting(db, AUTOPILOT_SETTING_KEY, clean, actor);
  return clean;
}

export async function getFreshCallerLeadCount(
  db: Db,
  memberId: string,
  marketId?: string
): Promise<{ freshCount: number; activePipelineCount: number }> {
  const conds = [eq(companies.assignedMemberId, memberId)];
  if (marketId) {
    conds.push(eq(companies.marketId, marketId));
  }

  const rows = await db
    .select({
      status: companies.status,
      notes: companies.notes,
    })
    .from(companies)
    .where(and(...conds));

  let freshCount = 0;
  let activePipelineCount = 0;
  for (const r of rows) {
    if (r.status === "APPROVED" || r.status === "SYNCED") {
      if (!r.notes || r.notes.trim() === "") {
        freshCount++;
      } else {
        activePipelineCount++;
      }
    } else if (
      ["CALLING", "CONNECTED", "PAIN_FOUND", "MEETING_BOOKED", "QUALIFIED", "NURTURE"].includes(r.status)
    ) {
      activePipelineCount++;
    }
  }
  return { freshCount, activePipelineCount };
}

export async function getAutopilotDashboardSnapshot(
  db: Db,
  defaultMarketId?: string
): Promise<AutopilotDashboardSnapshot> {
  const [config, members, runningRuns] = await Promise.all([
    getLeadAutopilotConfig(db),
    listTeamMembers(db),
    db
      .select({ marketId: researchRuns.marketId })
      .from(researchRuns)
      .where(
        and(
          inArray(researchRuns.status, ["RUNNING", "QUEUED"]),
          gte(researchRuns.createdAt, new Date(Date.now() - 15 * 60_000))
        )
      ),
  ]);

  const targetByMember = new Map(config.targets.map((t) => [t.memberId, t]));
  const callerMembers = members.filter(
    (m) => m.status !== "SUSPENDED" && m.role === "CALLER"
  );

  const callers: CallerQueueSnapshot[] = await Promise.all(
    callerMembers.map(async (m) => {
      const existingTarget = targetByMember.get(m.id) ?? null;
      const scopeMarketId =
        existingTarget?.marketId ||
        (m.nicheScope === "SELECTED" && m.allowedNicheIds?.[0]) ||
        defaultMarketId ||
        "";
      const counts = await getFreshCallerLeadCount(db, m.id, scopeMarketId || undefined);
      return {
        memberId: m.id,
        memberName: m.name,
        role: m.role,
        freshCount: counts.freshCount,
        activePipelineCount: counts.activePipelineCount,
        allowedNicheIds: m.allowedNicheIds || [],
        nicheScope: m.nicheScope,
        targetConfig: existingTarget,
      };
    })
  );

  return {
    config,
    callers,
    activeRunningMarketIds: runningRuns.map((r) => r.marketId).filter(Boolean) as string[],
  };
}

export interface AutopilotTickItemResult {
  memberId: string;
  memberName: string;
  marketId: string;
  action: "SKIPPED" | "TOPPED_UP_FROM_STAGING" | "DISCOVERED_AND_ASSIGNED" | "ALREADY_RUNNING" | "COOLDOWN" | "FAILED";
  freshBefore: number;
  assignedCount: number;
  freshAfter: number;
  runId?: string;
  message: string;
}

export async function runAutopilotTick(
  db: Db,
  opts: { actor?: string; forceMemberId?: string; waitForCompletion?: boolean } = {}
): Promise<{
  ok: boolean;
  masterEnabled: boolean;
  results: AutopilotTickItemResult[];
}> {
  const actor = opts.actor || "Auto-Pilot Engine";
  const config = await getLeadAutopilotConfig(db);

  if (!config.masterEnabled && !opts.forceMemberId) {
    return { ok: true, masterEnabled: false, results: [] };
  }

  const allMembers = await listTeamMembers(db);
  const memberMap = new Map(allMembers.map((m) => [m.id, m]));
  const allMarkets = await db.select().from(markets);
  const marketById = new Map(allMarkets.map((m) => [m.id, m]));

  const targetsToEvaluate = opts.forceMemberId
    ? config.targets.filter((t) => t.memberId === opts.forceMemberId)
    : config.targets.filter((t) => t.enabled);

  const results: AutopilotTickItemResult[] = [];
  let configDirty = false;

  for (const target of targetsToEvaluate) {
    const member = memberMap.get(target.memberId);
    if (!member || member.status === "SUSPENDED") {
      results.push({
        memberId: target.memberId,
        memberName: target.memberName,
        marketId: target.marketId,
        action: "SKIPPED",
        freshBefore: 0,
        assignedCount: 0,
        freshAfter: 0,
        message: "Member is no longer active.",
      });
      continue;
    }

    const resolvedMarketId =
      target.marketId ||
      (member.nicheScope === "SELECTED" && member.allowedNicheIds?.[0]) ||
      allMarkets.find((m) => m.key === "realestate")?.id ||
      allMarkets[0]?.id ||
      "";
    if (!resolvedMarketId || !marketById.has(resolvedMarketId)) {
      continue;
    }

    const { freshCount } = await getFreshCallerLeadCount(db, target.memberId, resolvedMarketId);

    // Check if caller has a pre-shift PKT replenishment window (top up to full batch 1h before shift starts)
    let inPreShiftWindow = false;
    if (typeof target.preShiftHourPkt === "number" && Number.isFinite(target.preShiftHourPkt)) {
      try {
        const pktHourRaw = Number(
          new Intl.DateTimeFormat("en-US", {
            timeZone: "Asia/Karachi",
            hour: "numeric",
            hour12: false,
          }).format(new Date())
        );
        const pktHour = pktHourRaw % 24;
        const prepHour = (target.preShiftHourPkt + 23) % 24;
        inPreShiftWindow = pktHour === prepHour || pktHour === target.preShiftHourPkt;
      } catch {
        inPreShiftWindow = false;
      }
    }

    if (opts.forceMemberId && !target.enabled) {
      target.enabled = true;
      configDirty = true;
    }

    if (freshCount <= target.triggerBelowFresh && target.cycleTargetMet) {
      target.cycleTargetMet = false;
      configDirty = true;
    }

    const needsContinuationFill = target.cycleTargetMet !== true && freshCount < target.targetBatchCount;
    if (!opts.forceMemberId && freshCount > target.triggerBelowFresh && !inPreShiftWindow && !needsContinuationFill) {
      results.push({
        memberId: target.memberId,
        memberName: member.name,
        marketId: resolvedMarketId,
        action: "SKIPPED",
        freshBefore: freshCount,
        assignedCount: 0,
        freshAfter: freshCount,
        message: `Queue healthy (${freshCount} fresh > trigger threshold ${target.triggerBelowFresh}).`,
      });
      continue;
    }

    const neededCount = Math.max(0, Math.min(200, target.targetBatchCount - freshCount));
    if (neededCount === 0) {
      if (!target.cycleTargetMet) {
        target.cycleTargetMet = true;
        configDirty = true;
      }
      results.push({
        memberId: target.memberId,
        memberName: member.name,
        marketId: resolvedMarketId,
        action: "SKIPPED",
        freshBefore: freshCount,
        assignedCount: 0,
        freshAfter: freshCount,
        message: `Caller already has ${freshCount}/${target.targetBatchCount} fresh leads.`,
      });
      continue;
    }

    // Check active running discovery job in this market (prevent duplicate concurrent launches)
    const [activeRun] = await db
      .select({ id: researchRuns.id })
      .from(researchRuns)
      .where(
        and(
          eq(researchRuns.marketId, resolvedMarketId),
          inArray(researchRuns.status, ["RUNNING", "QUEUED"]),
          gte(researchRuns.createdAt, new Date(Date.now() - 12 * 60_000))
        )
      )
      .orderBy(desc(researchRuns.createdAt))
      .limit(1);

    if (activeRun) {
      results.push({
        memberId: target.memberId,
        memberName: member.name,
        marketId: resolvedMarketId,
        action: "ALREADY_RUNNING",
        freshBefore: freshCount,
        assignedCount: 0,
        freshAfter: freshCount,
        runId: activeRun.id,
        message: `A discovery run (${activeRun.id.slice(0, 8)}) is already running for this niche.`,
      });
      continue;
    }

    // Respect cooldown unless Owner explicitly clicked Top Up Now or cycle is still filling toward target
    if (!opts.forceMemberId && target.lastTriggeredAt) {
      const elapsedMs = Date.now() - new Date(target.lastTriggeredAt).getTime();
      const cooldownMinutes = needsContinuationFill ? 4 : Math.max(5, target.cooldownMinutes || 20);
      const cooldownMs = cooldownMinutes * 60_000;
      if (Number.isFinite(elapsedMs) && elapsedMs < cooldownMs) {
        results.push({
          memberId: target.memberId,
          memberName: member.name,
          marketId: resolvedMarketId,
          action: "COOLDOWN",
          freshBefore: freshCount,
          assignedCount: 0,
          freshAfter: freshCount,
          message: `Cooldown active (${Math.ceil((cooldownMs - elapsedMs) / 60_000)}m remaining).`,
        });
        continue;
      }
    }

    // Load newest active ICP rule for this market (orders by updatedAt desc)
    const defaultRule = await getDefaultRule(db, resolvedMarketId).catch(() => null);
    const baseRule = (defaultRule?.config as RuleConfig | undefined) ?? undefined;
    const effectiveMinScore = Math.max(baseRule?.scoring?.minScore ?? 60, target.minIcpScore);
    const effectiveRule: RuleConfig | undefined = baseRule
      ? {
          ...baseRule,
          scoring: {
            ...baseRule.scoring,
            minScore: effectiveMinScore,
          },
        }
      : undefined;
    const activeGate = resolveGate(effectiveRule?.gate);

    // Step A: Immediately assign any already-qualified unassigned staging leads meeting minIcpScore!
    let assignedSoFar = 0;
    const postApprovalSet = new Set<string>(POST_APPROVAL as readonly string[]);
    const allRows = await loadLeadRows(db, "all", resolvedMarketId);
    const readyStaging = allRows
      .filter(
        (l) =>
          isCleanStagingReviewLead(l, postApprovalSet, true) &&
          (l.icpScore ?? 0) >= effectiveMinScore &&
          passesLeadRowGate(l, activeGate, effectiveRule)
      )
      .sort((a, b) => (b.icpScore ?? 0) - (a.icpScore ?? 0))
      .slice(0, neededCount);

    if (readyStaging.length > 0 && target.autoApproveToCrm) {
      const batchRes = await approveCompaniesBatch(
        db,
        readyStaging.map((l) => l.id),
        {
          actor,
          note: `Auto-Pilot topped up (${effectiveMinScore}+ ICP)`,
          assignedMemberId: target.memberId,
          assignedMemberName: member.name,
          marketId: resolvedMarketId,
        }
      );
      assignedSoFar += batchRes.approvedIds.length;
    }

    const remainingNeeded = Math.max(0, neededCount - assignedSoFar);
    if (remainingNeeded === 0) {
      const nowIso = new Date().toISOString();
      target.cycleTargetMet = true;
      target.lastTriggeredAt = nowIso;
      target.lastStatus = "COMPLETED";
      target.lastMessage = `Assigned ${assignedSoFar} existing ${effectiveMinScore}+ ICP leads from staging to ${member.name}.`;
      configDirty = true;
      results.push({
        memberId: target.memberId,
        memberName: member.name,
        marketId: resolvedMarketId,
        action: "TOPPED_UP_FROM_STAGING",
        freshBefore: freshCount,
        assignedCount: assignedSoFar,
        freshAfter: freshCount + assignedSoFar,
        message: target.lastMessage,
      });
      continue;
    }

    // Step B: Launch Autonomous Web Discovery to source & qualify remaining leads
    const marketName = marketById.get(resolvedMarketId)?.name || "Target Niche";
    const runId = await createResearchRun(db, {
      mode: remainingNeeded <= 25 ? "small" : "full",
      ruleId: defaultRule?.id ?? null,
      marketId: resolvedMarketId,
      actor: `Auto-Pilot (${member.name} • ${marketName})`,
      maxCandidates: remainingNeeded,
      concurrency: 8,
      pagesPerCompany: 3,
      effectiveRuleConfig: effectiveRule,
      autoAssignMemberId: target.memberId,
      autoAssignMemberName: member.name,
      autoApproveOnQualify: target.autoApproveToCrm,
    });

    target.lastTriggeredAt = new Date().toISOString();
    target.lastRunId = runId;
    target.lastStatus = "RUNNING";
    target.lastMessage = `Sourcing ${remainingNeeded} fresh ${effectiveMinScore}+ ICP leads for ${member.name}...`;
    configDirty = true;
    await setSetting(db, AUTOPILOT_SETTING_KEY, config, actor);
    configDirty = false;

    const executeAndAssign = async () => {
      let addedFromRun = 0;
      try {
        const counters = await executeRun(db, runId, {
          timeoutMs: 3800,
          maxWallClockMs: Math.min(Math.max(150_000 + remainingNeeded * 5_000, 180_000), 720_000),
          autoEnrich: true,
        });

        const freshIds = counters.qualifiedCompanyIds || [];
        if (freshIds.length > 0) {
          const latestRows = await loadLeadRows(db, "all", resolvedMarketId);
          const idSet = new Set(freshIds);
          const validIds = latestRows
            .filter(
              (r) =>
                idSet.has(r.id) &&
                (r.icpScore ?? 0) >= effectiveMinScore &&
                passesLeadRowGate(r, activeGate, effectiveRule)
            )
            .map((r) => r.id);

          if (validIds.length > 0 && target.autoApproveToCrm) {
            const approved = await approveCompaniesBatch(db, validIds, {
              actor: "Auto-Pilot Engine",
              note: `Auto-Pilot verified (${effectiveMinScore}+ ICP)`,
              assignedMemberId: target.memberId,
              assignedMemberName: member.name,
              marketId: resolvedMarketId,
            });
            addedFromRun = approved.approvedIds.length;
          } else if (validIds.length > 0) {
            await db
              .update(companies)
              .set({
                assignedMemberId: target.memberId,
                assignedMemberName: member.name,
              })
              .where(inArray(companies.id, validIds));
            addedFromRun = validIds.length;
          }
        }

        const totalAdded = assignedSoFar + addedFromRun;
        const [finalRunRow] = await db
          .select({ status: researchRuns.status, lastError: researchRuns.lastError })
          .from(researchRuns)
          .where(eq(researchRuns.id, runId))
          .limit(1);
        const runFailedReason =
          finalRunRow?.status === "FAILED" && finalRunRow.lastError ? finalRunRow.lastError : null;

        const latestCfg = await getLeadAutopilotConfig(db);
        const updTarget = latestCfg.targets.find((t) => t.memberId === target.memberId);
        if (updTarget) {
          const afterCheck = await getFreshCallerLeadCount(db, target.memberId, resolvedMarketId).catch(() => ({
            freshCount: freshCount + totalAdded,
          }));
          updTarget.cycleTargetMet = afterCheck.freshCount >= updTarget.targetBatchCount;
          updTarget.lastStatus =
            runFailedReason && totalAdded === 0
              ? "FAILED"
              : totalAdded > 0
              ? "COMPLETED"
              : "EXHAUSTED";
          updTarget.lastMessage = runFailedReason
            ? totalAdded > 0
              ? `Auto-loaded ${totalAdded} staging leads to ${member.name}; web discovery paused: ${runFailedReason}`
              : runFailedReason
            : totalAdded > 0
            ? `Auto-loaded ${totalAdded} verified ${effectiveMinScore}+ ICP leads to ${member.name}.`
            : `No new ${effectiveMinScore}+ leads passed ICP gates in this cycle (scanned ${counters.totalCandidates}).`;
          await setSetting(db, AUTOPILOT_SETTING_KEY, latestCfg, actor);
        }

        if (finalRunRow?.status !== "FAILED") {
          await db
            .update(researchRuns)
            .set({ status: "COMPLETED", finishedAt: new Date(), updatedAt: new Date() })
            .where(eq(researchRuns.id, runId));
        }

        if (totalAdded > 0) {
          await Promise.all([
            createNotification(db, {
              recipientMemberId: "OWNER",
              title: `Auto-Pilot Loaded ${totalAdded} Leads for ${member.name}`,
              message: `${totalAdded} leads (${effectiveMinScore}+ ICP) verified and pushed into ${member.name}'s dialer queue.`,
              category: "lead_assigned",
              link: "/discover",
            }),
            createNotification(db, {
              recipientMemberId: target.memberId,
              title: `${totalAdded} Fresh Leads Ready in Your Queue`,
              message: `Auto-Pilot topped up ${totalAdded} verified leads (${effectiveMinScore}+ ICP) ready for calling.`,
              category: "lead_assigned",
              link: "/caller",
            }),
          ]);
        }

        await audit(db, {
          actor,
          action: "autopilot.refill_completed",
          entityType: "research_run",
          entityId: runId,
          details: {
            memberId: target.memberId,
            memberName: member.name,
            marketId: resolvedMarketId,
            minIcpScore: effectiveMinScore,
            assignedSoFar,
            addedFromRun,
            totalAdded,
          },
        });
      } catch (err: any) {
        const latestCfg = await getLeadAutopilotConfig(db);
        const updTarget = latestCfg.targets.find((t) => t.memberId === target.memberId);
        if (updTarget) {
          updTarget.lastStatus = "FAILED";
          updTarget.lastMessage = err?.message || "Auto-Pilot run failed";
          await setSetting(db, AUTOPILOT_SETTING_KEY, latestCfg, actor);
        }
        await db
          .update(researchRuns)
          .set({
            status: "FAILED",
            lastError: err?.message || "Auto-Pilot run failed",
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(researchRuns.id, runId));
      }
      return addedFromRun;
    };

    if (opts.waitForCompletion) {
      const addedFromRun = await executeAndAssign();
      const totalAdded = assignedSoFar + addedFromRun;
      results.push({
        memberId: target.memberId,
        memberName: member.name,
        marketId: resolvedMarketId,
        action: "DISCOVERED_AND_ASSIGNED",
        freshBefore: freshCount,
        assignedCount: totalAdded,
        freshAfter: freshCount + totalAdded,
        runId,
        message: `Auto-loaded ${totalAdded} leads (${effectiveMinScore}+ ICP) for ${member.name}.`,
      });
    } else {
      void executeAndAssign();
      results.push({
        memberId: target.memberId,
        memberName: member.name,
        marketId: resolvedMarketId,
        action: "DISCOVERED_AND_ASSIGNED",
        freshBefore: freshCount,
        assignedCount: assignedSoFar,
        freshAfter: freshCount + assignedSoFar,
        runId,
        message: `Started Auto-Pilot discovery (${runId.slice(0, 8)}) targeting ${remainingNeeded} fresh ${effectiveMinScore}+ ICP leads for ${member.name}.`,
      });
    }
  }

  if (configDirty) {
    await setSetting(db, AUTOPILOT_SETTING_KEY, config, actor);
  }

  return { ok: true, masterEnabled: config.masterEnabled, results };
}
