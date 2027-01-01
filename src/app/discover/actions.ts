"use server";

import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { getDb, type Db } from "@/server/db/client";
import { companies, contacts, leadScores, researchRuns, sources } from "@/server/db/schema";
import { createCandidate, type CandidateInput } from "@/server/repo/companies";
import { getActor, getSetting, setSetting } from "@/server/repo/settings";
import { getActiveContext } from "@/server/repo/markets";
import {
  isMemberAllowedInMarket,
  requireAuthenticatedMember,
  requireCompanyAccess,
  requireOwnerOrManager,
  requirePermission,
} from "@/server/auth-guards";
import { isSafeExternalHttpUrl } from "@/server/domain/url-safety";
import { resolveGate, passesLeadRowGate, isCleanStagingReviewLead, type LeadGate } from "@/server/domain/gate";
import { POST_APPROVAL } from "@/server/domain/lifecycle";
import { audit } from "@/server/repo/audit";
import type { LeadRow } from "@/server/repo/queue";

export async function addCandidateAction(input: CandidateInput, force = false) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["discoverLeads", "editContacts"]);
    const { market } = await getActiveContext(db);
    if (input.website && !isSafeExternalHttpUrl(input.website.startsWith("http") ? input.website : `https://${input.website}`)) {
      return { ok: false, error: "Invalid or unsafe website URL." };
    }
    const actor = activeMember?.name || (await getActor(db));
    const result = await createCandidate(db, input, { actor, force, marketId: market.id });

    // If a Caller added a candidate manually, auto-assign to them
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);
    if (!isOwnerOrManager && activeMember.id !== "guest" && result.kind === "created") {
      await db
        .update(companies)
        .set({
          assignedMemberId: activeMember.id,
          assignedMemberName: activeMember.name,
        })
        .where(eq(companies.id, result.id));
    }

    revalidatePath("/caller");
    revalidatePath("/leads");
    revalidatePath("/review");
    revalidatePath("/discover");
    revalidatePath("/usage");
    revalidatePath("/");
    return { ok: true, result };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to intake candidate" };
  }
}

export async function batchUrlsAction(urls: string[]) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "discoverLeads");
    const { market } = await getActiveContext(db);
    const actor = activeMember?.name || (await getActor(db));
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);

    const results = [];
    for (const rawUrl of urls) {
      const clean = rawUrl.trim();
      if (!clean) continue;
      const normalized = clean.startsWith("http") ? clean : `https://${clean}`;
      if (!isSafeExternalHttpUrl(normalized)) continue;
      let initialName = `${market.name} Prospect`;
      try {
        const u = new URL(normalized);
        initialName =
          u.hostname.replace(/^www\./, "").split(".")[0]?.replace(/[-_]/g, " ") || initialName;
        initialName = initialName.charAt(0).toUpperCase() + initialName.slice(1);
      } catch {}

      const res = await createCandidate(
        db,
        {
          name: initialName,
          website: clean,
          provider: "manual_entry",
        },
        { actor, marketId: market.id }
      );
      if (!isOwnerOrManager && activeMember.id !== "guest" && res.kind === "created") {
        await db
          .update(companies)
          .set({
            assignedMemberId: activeMember.id,
            assignedMemberName: activeMember.name,
          })
          .where(eq(companies.id, res.id));
      }
      results.push({ url: clean, res });
    }

    revalidatePath("/caller");
    revalidatePath("/leads");
    revalidatePath("/review");
    revalidatePath("/discover");
    revalidatePath("/usage");
    revalidatePath("/");
    return { ok: true, results };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to intake batch URLs" };
  }
}

export async function getActiveRulesForDiscoveryAction() {
  try {
    const db = await getDb();
    await requireAuthenticatedMember(db);
    const { market, rule, tenant } = await getActiveContext(db);
    return { ok: true, rule: rule.config, market, tenant };
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}

export async function runBulkDiscoveryAction(options: {
  targetCount: number;
  concurrency?: number;
  providerFilter?: string[];
  mode?: "full" | "test" | "small";
}) {
  return runLeadDiscoveryAction({
    targetCount: options.targetCount,
  });
}

export async function getDiscoveryProgressAction(runId: string, sinceIso?: string) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "discoverLeads");
    let [runRow] = await db
      .select()
      .from(researchRuns)
      .where(eq(researchRuns.id, runId))
      .limit(1);

    if (!runRow) {
      return { ok: false, error: "Run not found" };
    }
    if (runRow.marketId && !(await isMemberAllowedInMarket(db, activeMember, runRow.marketId))) {
      return { ok: false, error: "Forbidden" };
    }

    const { executeQueuedBatch } = await import("@/server/research/runner");

    // Serverless Driver: If run is RUNNING, execute the next batch of queued jobs in this cycle
    if (runRow.status === "RUNNING") {
      try {
        await executeQueuedBatch(db, runId, 2);
        const [refreshed] = await db
          .select()
          .from(researchRuns)
          .where(eq(researchRuns.id, runId))
          .limit(1);
        if (refreshed) {
          runRow = refreshed;
        }
      } catch (execErr) {
        console.error("Batch execution error in getDiscoveryProgressAction:", execErr);
      }
    }

    const { getRunTelemetry } = await import("@/server/research/telemetry");
    const memoryLogs = getRunTelemetry(runId, sinceIso);

    // Database-persisted telemetry synthesis: 0 dropped logs across serverless lambdas
    const { researchJobs } = await import("@/server/db/schema");
    const completedJobs = await db
      .select({
        id: researchJobs.id,
        status: researchJobs.status,
        result: researchJobs.result,
        finishedAt: researchJobs.finishedAt,
      })
      .from(researchJobs)
      .where(
        and(
          eq(researchJobs.runId, runId),
          inArray(researchJobs.status, ["COMPLETED", "FAILED"])
        )
      )
      .orderBy(desc(researchJobs.finishedAt))
      .limit(60);

    const dbLogs: any[] = [];
    const sinceTime = sinceIso ? new Date(sinceIso).getTime() : 0;

    for (const j of completedJobs) {
      if (!j.finishedAt) continue;
      const jobTime = j.finishedAt.getTime();
      if (sinceTime > 0 && jobTime <= sinceTime) continue;

      const res = j.result as any;
      if (j.status === "COMPLETED" && res) {
        const isApproved =
          res.status === "APPROVED" || res.status === "NEEDS_REVIEW";
        const timeStr = j.finishedAt.toTimeString().slice(0, 8);
        if (isApproved) {
          dbLogs.push({
            id: `job-app-${j.id}`,
            runId,
            timestamp: timeStr,
            isoTime: j.finishedAt.toISOString(),
            stage: "APPROVED",
            level: "success",
            companyName: res.companyName,
            domain: res.domain,
            message: `[ACCEPTED: ICP Qualified] "${res.companyName}" (${res.domain}) • Score: ${res.icpScore}/100 • Discovered ${res.contactsDiscovered} contacts & ${res.factsRecorded} verified facts.`,
          });
        } else {
          const reason =
            res.gateReasons?.length
              ? res.gateReasons.join("; ")
              : res.gateMissing?.length
              ? `Missing: ${res.gateMissing.join(", ")}`
              : res.summary || "Did not meet strict ICP thresholds";
          dbLogs.push({
            id: `job-gate-${j.id}`,
            runId,
            timestamp: timeStr,
            isoTime: j.finishedAt.toISOString(),
            stage: "GATE",
            level: "rejection",
            companyName: res.companyName,
            domain: res.domain,
            message: `[REJECTED: Quality Gate] "${res.companyName}" (${res.domain}) — ${reason}`,
          });
        }
      }
    }

    const logMap = new Map<string, any>();
    for (const l of memoryLogs) logMap.set(l.id, l);
    for (const l of dbLogs) {
      if (!logMap.has(l.id)) logMap.set(l.id, l);
    }
    const logs = Array.from(logMap.values()).sort((a, b) => a.isoTime.localeCompare(b.isoTime));

    const isFinished =
      runRow.status === "COMPLETED" ||
      runRow.status === "FAILED" ||
      runRow.status === "CANCELLED" ||
      runRow.status === "PARTIAL";

    let leads: any[] = [];
    let totalReviewCount = 0;
    let crmReadyCount = 0;

    if (isFinished && runRow.marketId) {
      const { rule } = await getActiveContext(db);

      const isOwnerOrManager =
        activeMember.role === "OWNER" || Boolean(activeMember.permissions?.manageTeamAndSettings);
      const { loadLeadRows } = await import("@/server/repo/queue");
      const allMarketRows = await loadLeadRows(db, "all", runRow.marketId);
      const scopedRows = isOwnerOrManager
        ? allMarketRows
        : allMarketRows.filter((l) => l.assignedMemberId === activeMember.id);

      const activeRuleConfig = (rule.config as any) || null;
      const activeGate = resolveGate(activeRuleConfig?.gate);
      const postApprovalSet = new Set<string>(POST_APPROVAL as readonly string[]);

      const qualifiedLeads = scopedRows.filter((l) => passesLeadRowGate(l, activeGate, activeRuleConfig));
      const pendingLeads = qualifiedLeads.filter((l) =>
        isCleanStagingReviewLead(l, postApprovalSet, isOwnerOrManager)
      );
      crmReadyCount = qualifiedLeads.filter((l) => postApprovalSet.has(l.status)).length;
      totalReviewCount = pendingLeads.length;
      leads = JSON.parse(JSON.stringify(pendingLeads.slice(0, 100)));
    }

    return {
      ok: true,
      runId,
      status: runRow.status,
      counters: runRow.counters || {},
      logs,
      isFinished,
      lastError: runRow.lastError,
      leads,
      totalReviewCount,
      crmReadyCount,
    };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to fetch run progress" };
  }
}

export interface SavedIcpPreset {
  id: string;
  label: string;
  marketKey: string;
  states: string[];
  cities: string[];
  keywords: string[];
  negativeKeywords: string[];
  subNiche: string;
  businessType: "both" | "residential" | "commercial";
  minEmployees: number | null;
  maxEmployees: number | null;
  minDoors: number | null;
  targetTitles: string[];
  serviceOfferings: string[];
  minScore: number;
  gate?: Partial<LeadGate>;
  preferredGate?: Partial<LeadGate>;
  createdAt?: string;
}

const SAVED_PRESETS_SETTING_KEY = "saved_icp_presets_by_market";

export async function getSavedIcpPresetsAction(marketKey: string): Promise<{
  ok: boolean;
  presets: SavedIcpPreset[];
}> {
  try {
    const db = await getDb();
    await requireAuthenticatedMember(db);
    const map =
      (await getSetting<Record<string, SavedIcpPreset[]>>(db, SAVED_PRESETS_SETTING_KEY)) || {};
    return {
      ok: true,
      presets: Array.isArray(map[marketKey]) ? map[marketKey] : [],
    };
  } catch {
    return { ok: false, presets: [] };
  }
}

export async function saveIcpPresetAction(marketKey: string, preset: SavedIcpPreset): Promise<{
  ok: boolean;
  presets?: SavedIcpPreset[];
  error?: string;
}> {
  try {
    const db = await getDb();
    await requirePermission(db, "discoverLeads");
    const actor = await getActor(db);
    const map =
      (await getSetting<Record<string, SavedIcpPreset[]>>(db, SAVED_PRESETS_SETTING_KEY)) || {};
    const existing = Array.isArray(map[marketKey]) ? map[marketKey] : [];
    const nextList = [
      ...existing.filter((p) => p.id !== preset.id),
      { ...preset, marketKey, createdAt: preset.createdAt || new Date().toISOString() },
    ];
    await setSetting(db, SAVED_PRESETS_SETTING_KEY, { ...map, [marketKey]: nextList }, actor);
    revalidatePath("/discover");
    return { ok: true, presets: nextList };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to save preset" };
  }
}

export async function deleteIcpPresetAction(marketKey: string, presetId: string): Promise<{
  ok: boolean;
  presets?: SavedIcpPreset[];
  error?: string;
}> {
  try {
    const db = await getDb();
    await requirePermission(db, "discoverLeads");
    const actor = await getActor(db);
    const map =
      (await getSetting<Record<string, SavedIcpPreset[]>>(db, SAVED_PRESETS_SETTING_KEY)) || {};
    const existing = Array.isArray(map[marketKey]) ? map[marketKey] : [];
    const nextList = existing.filter((p) => p.id !== presetId);
    await setSetting(db, SAVED_PRESETS_SETTING_KEY, { ...map, [marketKey]: nextList }, actor);
    revalidatePath("/discover");
    return { ok: true, presets: nextList };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to delete preset" };
  }
}

const VALID_HVAC_SERVICE_KEYS = new Set([
  "replacement",
  "installation",
  "repair",
  "maintenance",
  "emergency",
  "indoor_air_quality",
]);

function extractServiceKeysFromOfferings(offerings?: string[]): string[] {
  if (!offerings || offerings.length === 0) return [];
  return offerings
    .map((o) => o.trim().toLowerCase())
    .filter((o) => VALID_HVAC_SERVICE_KEYS.has(o));
}

export async function startLeadDiscoveryAction(
  options: {
    targetCount?: number;
    cities?: string[];
    states?: string[];
    keywords?: string[];
    negativeKeywords?: string[];
    subNiche?: string;
    businessType?: "residential" | "commercial" | "both";
    minScore?: number;
    gate?: Partial<LeadGate>;
    preferredGate?: Partial<LeadGate>;
    minEmployees?: number | null;
    maxEmployees?: number | null;
    minDoors?: number | null;
    targetTitles?: string[];
    serviceOfferings?: string[];
  } = {}
) {
  const startedAtMs = Date.now();
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "discoverLeads");
    const { market, rule: defaultRule } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false, error: "Forbidden: Market access denied" };
    }
    const actorName = activeMember?.name || (await getActor(db));
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);
    const canEditRules =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.editRules);

    const { saveRule, reEvaluateLeadsWithRule } = await import("@/server/repo/rules");
    const { createResearchRun, prepareRunCandidates, executeQueuedBatch, executeRun } = await import("@/server/research/runner");
    const { recordRunTelemetry } = await import("@/server/research/telemetry");
    const { loadLeadRows } = await import("@/server/repo/queue");

    let ruleConfig = (defaultRule.config as any) || {};
    const mergedGate = resolveGate(options.gate ?? ruleConfig?.gate);

    const statesToUse: string[] =
      options.states && options.states.length > 0
        ? options.states
        : ruleConfig?.geography?.states?.length
        ? ruleConfig.geography.states
        : ["TX"];
    const citiesToUse: string[] =
      options.cities !== undefined ? options.cities : ruleConfig?.geography?.cities || [];
    const keywordsToUse: string[] =
      options.keywords && options.keywords.length > 0
        ? options.keywords
        : ruleConfig?.discovery?.keywords?.length
        ? ruleConfig.discovery.keywords
        : market.keywords?.length
        ? market.keywords
        : [market.name];
    const negativeKeywordsToUse: string[] =
      options.negativeKeywords !== undefined
        ? options.negativeKeywords
        : ruleConfig?.discovery?.negativeKeywords || [];
    const subNicheToUse: string =
      options.subNiche !== undefined
        ? options.subNiche
        : ruleConfig?.discovery?.subNiche || "";
    const isProductMarketingMarket =
      market.key === "product_marketing" || market.category === "product_marketing";
    const businessTypeToUse: "residential" | "commercial" | "both" = isProductMarketingMarket
      ? "both"
      : options.businessType !== undefined
      ? options.businessType
      : ruleConfig?.businessType || "both";
    const minScoreToUse: number =
      options.minScore !== undefined
        ? options.minScore
        : ruleConfig?.scoring?.minScore ?? (isProductMarketingMarket ? 45 : 60);
    const minEmployeesToUse: number | null =
      options.minEmployees !== undefined
        ? options.minEmployees
        : ruleConfig?.size?.minEmployees ?? null;
    const maxEmployeesToUse: number | null =
      options.maxEmployees !== undefined
        ? options.maxEmployees
        : ruleConfig?.size?.maxEmployees ?? null;
    const minDoorsToUse: number | null = isProductMarketingMarket
      ? null
      : options.minDoors !== undefined
      ? options.minDoors
      : ruleConfig?.size?.minDoors ?? null;

    const hasCustomInputs =
      options.cities !== undefined ||
      (options.states && options.states.length > 0) ||
      options.minScore !== undefined ||
      (options.keywords && options.keywords.length > 0) ||
      options.negativeKeywords !== undefined ||
      options.subNiche !== undefined ||
      options.businessType !== undefined ||
      options.minEmployees !== undefined ||
      options.maxEmployees !== undefined ||
      options.minDoors !== undefined ||
      options.targetTitles !== undefined ||
      options.serviceOfferings !== undefined ||
      options.gate !== undefined ||
      options.preferredGate !== undefined;

    if (hasCustomInputs) {
      const isHvacKw =
        market.key === "hvac" ||
        keywordsToUse.some((k) =>
          /\b(hvac|air conditioning|heating|furnace|ac replacement)\b/i.test(k)
        );
      const selectedServiceKeys = extractServiceKeysFromOfferings(options.serviceOfferings);
      const targetTitlesToUse =
        options.targetTitles !== undefined
          ? options.targetTitles
          : ruleConfig?.contacts?.targetTitles || [];
      const serviceIntentsToUse =
        options.serviceOfferings !== undefined
          ? options.serviceOfferings
          : ruleConfig?.discovery?.serviceIntents || (isHvacKw ? ["replacement", "installation"] : []);

      const previousRuleJson = JSON.stringify(defaultRule.config ?? {});
      const nextRuleConfig = {
        ...ruleConfig,
        businessType: businessTypeToUse,
        services: {
          ...ruleConfig.services,
          requiredAnyOf: isHvacKw
            ? selectedServiceKeys.length > 0
              ? selectedServiceKeys
              : ruleConfig.services?.requiredAnyOf || ["replacement", "installation"]
            : [],
        },
        contacts: {
          ...ruleConfig.contacts,
          targetTitles: targetTitlesToUse,
        },
        geography: {
          ...ruleConfig.geography,
          states: statesToUse,
          cities: citiesToUse,
        },
        discovery: {
          ...ruleConfig.discovery,
          keywords: keywordsToUse,
          negativeKeywords: negativeKeywordsToUse,
          subNiche: subNicheToUse,
          serviceIntents: serviceIntentsToUse,
          strictNicheMatch: true,
        },
        scoring: {
          ...ruleConfig.scoring,
          minScore: minScoreToUse,
        },
        size: {
          ...ruleConfig.size,
          minEmployees: minEmployeesToUse,
          maxEmployees: maxEmployeesToUse,
          minDoors: minDoorsToUse,
        },
        gate: mergedGate,
        preferredGate:
          options.preferredGate !== undefined
            ? { ...ruleConfig.preferredGate, ...options.preferredGate }
            : ruleConfig.preferredGate,
      };
      ruleConfig = nextRuleConfig;

      // Persist + re-score when user can edit rules and ICP changed
      if (canEditRules && JSON.stringify(nextRuleConfig) !== previousRuleJson) {
        try {
          await saveRule(db, defaultRule.id, { name: defaultRule.name, config: nextRuleConfig }, actorName);
        } catch (saveErr: any) {
          // Never silently run with the OLD ICP: tell the owner exactly what is invalid.
          return {
            ok: false,
            error: `Your ICP settings could not be saved: ${saveErr?.message || "invalid configuration"}. Fix it and run again.`,
          };
        }
        try {
          await reEvaluateLeadsWithRule(db, defaultRule.id, actorName);
        } catch {
          // Non-blocking: discovery proceeds with the saved rule.
        }
      }
    }

    const requestedCount = Number(options.targetCount);
    const targetCount = Number.isFinite(requestedCount)
      ? Math.max(Math.min(Math.round(requestedCount), 200), 1)
      : 25;
    const mode = targetCount <= 25 ? "small" : "full";

    const runId = await createResearchRun(db, {
      mode,
      ruleId: defaultRule.id,
      marketId: market.id,
      actor: `${actorName} (${market.name})`,
      maxCandidates: targetCount,
      concurrency: 8,
      pagesPerCompany: 3,
      providerFilter: undefined,
      effectiveRuleConfig: ruleConfig,
    });

    recordRunTelemetry(runId, {
      stage: "INIT",
      level: "info",
      message: `Lead discovery launched for ${market.name}. Target: ${targetCount} verified leads.`,
    });

    const assignMemberId = !isOwnerOrManager && activeMember.id !== "guest" ? activeMember.id : null;
    const assignMemberName = !isOwnerOrManager && activeMember.id !== "guest" ? activeMember.name : null;

    // Execute in background immediately so the client gets runId instantly and never runs duplicate intake/search
    (async () => {
      try {
        const counters = await executeRun(db, runId, {
          timeoutMs: 3800,
          maxWallClockMs: Math.min(Math.max(150_000 + targetCount * 6_000, 210_000), 900_000), // scales with target
          autoEnrich: true,
        });

        if (assignMemberId && counters.qualifiedCompanyIds && counters.qualifiedCompanyIds.length > 0) {
          try {
            await db
              .update(companies)
              .set({
                assignedMemberId: assignMemberId,
                assignedMemberName: assignMemberName,
              })
              .where(
                and(
                  inArray(companies.id, counters.qualifiedCompanyIds),
                  or(isNull(companies.assignedMemberId), eq(companies.assignedMemberId, ""))
                )
              );
          } catch (assignErr) {
            console.warn("Non-fatal caller assignment warning:", assignErr);
          }
        }

        let livePassedGateCount = counters.approvedCount || counters.qualifiedCompanyIds?.length || 0;
        try {
          const allMarketRows = await loadLeadRows(db, "all", market.id);
          const liveQualifiedIds = new Set(counters.qualifiedCompanyIds || []);
          if (liveQualifiedIds.size > 0) {
            const recount = allMarketRows.filter((r) => liveQualifiedIds.has(r.id) && passesLeadRowGate(r, mergedGate, ruleConfig)).length;
            if (recount > 0) livePassedGateCount = recount;
          }
        } catch (calcErr) {
          console.warn("Non-fatal gate recount warning:", calcErr);
        }

        const enrichedCounters = {
          ...counters,
          totalCandidates: counters.totalCandidates,
          createdCompanies: counters.createdCompanies || 0,
          approvedCount: livePassedGateCount,
          targetCount,
          memberId: activeMember.id,
          memberName: activeMember.name,
          memberRole: activeMember.role,
          marketName: market.name,
          states: statesToUse,
          cities: citiesToUse,
          durationMs: Date.now() - startedAtMs,
        };

        const [currentRun] = await db
          .select({ status: researchRuns.status, lastError: researchRuns.lastError })
          .from(researchRuns)
          .where(eq(researchRuns.id, runId))
          .limit(1);

        const finalRunStatus =
          currentRun?.status === "FAILED" || Boolean(currentRun?.lastError)
            ? "FAILED"
            : "COMPLETED";

        await Promise.all([
          db
            .update(researchRuns)
            .set({
              status: finalRunStatus,
              counters: enrichedCounters as any,
              finishedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(researchRuns.id, runId)),
          audit(db, {
            actor: activeMember.name,
            action: "discovery.completed",
            entityType: "research_run",
            entityId: runId,
            details: {
              memberId: activeMember.id,
              memberName: activeMember.name,
              marketId: market.id,
              marketName: market.name,
              targetCount,
              qualifiedCount: livePassedGateCount,
              totalScanned: counters.totalCandidates,
              durationMs: Date.now() - startedAtMs,
            },
          }),
        ]);
      } catch (err: any) {
        console.error("Background lead discovery failed:", err);
        const errMsg = err?.cause?.message ? `${err.message} (${err.cause.message})` : (err?.message || String(err));
        recordRunTelemetry(runId, {
          stage: "FAILED",
          level: "error",
          message: `Discovery Run Failed: ${errMsg}`,
        });
        await db
          .update(researchRuns)
          .set({
            status: "FAILED",
            lastError: errMsg,
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(researchRuns.id, runId));
      }
    })();

    return {
      ok: true,
      runId,
      targetCount,
      gate: mergedGate,
      preferredGate: ruleConfig?.preferredGate,
    };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to start lead discovery" };
  }
}

export async function runLeadDiscoveryAction(
  options: {
    targetCount?: number;
    cities?: string[];
    states?: string[];
    keywords?: string[];
    negativeKeywords?: string[];
    subNiche?: string;
    businessType?: "residential" | "commercial" | "both";
    minScore?: number;
    gate?: Partial<LeadGate>;
    preferredGate?: Partial<LeadGate>;
    minEmployees?: number | null;
    maxEmployees?: number | null;
    minDoors?: number | null;
    targetTitles?: string[];
    serviceOfferings?: string[];
  } = {}
) {
  const startedAtMs = Date.now();
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "discoverLeads");
    const { market, rule: defaultRule } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false, error: "Forbidden: Market access denied" };
    }
    const actorName = activeMember?.name || (await getActor(db));
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);
    const canEditRules =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.editRules);

    const { saveRule, reEvaluateLeadsWithRule } = await import("@/server/repo/rules");
    const { createResearchRun, executeRun } = await import("@/server/research/runner");
    const { loadLeadRows } = await import("@/server/repo/queue");

    let ruleConfig = (defaultRule.config as any) || {};
    const mergedGate = resolveGate(options.gate ?? ruleConfig?.gate);

    const statesToUse: string[] =
      options.states && options.states.length > 0
        ? options.states
        : ruleConfig?.geography?.states?.length
        ? ruleConfig.geography.states
        : ["TX"];
    const citiesToUse: string[] =
      options.cities !== undefined ? options.cities : ruleConfig?.geography?.cities || [];
    const keywordsToUse: string[] =
      options.keywords && options.keywords.length > 0
        ? options.keywords
        : ruleConfig?.discovery?.keywords?.length
        ? ruleConfig.discovery.keywords
        : market.keywords?.length
        ? market.keywords
        : [market.name];
    const negativeKeywordsToUse: string[] =
      options.negativeKeywords !== undefined
        ? options.negativeKeywords
        : ruleConfig?.discovery?.negativeKeywords || [];
    const subNicheToUse: string =
      options.subNiche !== undefined
        ? options.subNiche
        : ruleConfig?.discovery?.subNiche || "";
    const isProductMarketingMarket =
      market.key === "product_marketing" || market.category === "product_marketing";
    const businessTypeToUse: "residential" | "commercial" | "both" = isProductMarketingMarket
      ? "both"
      : options.businessType !== undefined
      ? options.businessType
      : ruleConfig?.businessType || "both";
    const minScoreToUse: number =
      options.minScore !== undefined
        ? options.minScore
        : ruleConfig?.scoring?.minScore ?? (isProductMarketingMarket ? 45 : 60);
    const minEmployeesToUse: number | null =
      options.minEmployees !== undefined
        ? options.minEmployees
        : ruleConfig?.size?.minEmployees ?? null;
    const maxEmployeesToUse: number | null =
      options.maxEmployees !== undefined
        ? options.maxEmployees
        : ruleConfig?.size?.maxEmployees ?? null;
    const minDoorsToUse: number | null = isProductMarketingMarket
      ? null
      : options.minDoors !== undefined
      ? options.minDoors
      : ruleConfig?.size?.minDoors ?? null;

    // Update rule config if user has permission
    if (
      canEditRules &&
      (options.cities !== undefined ||
        (options.states && options.states.length > 0) ||
        options.minScore !== undefined ||
        (options.keywords && options.keywords.length > 0) ||
        options.negativeKeywords !== undefined ||
        options.subNiche !== undefined ||
        options.businessType !== undefined ||
        options.minEmployees !== undefined ||
        options.maxEmployees !== undefined ||
        options.minDoors !== undefined ||
        options.targetTitles !== undefined ||
        options.serviceOfferings !== undefined ||
        options.gate !== undefined ||
        options.preferredGate !== undefined)
    ) {
      const isHvacKw =
        market.key === "hvac" ||
        keywordsToUse.some((k) =>
          /\b(hvac|air conditioning|heating|furnace|ac replacement)\b/i.test(k)
        );
      const selectedServiceKeys = extractServiceKeysFromOfferings(options.serviceOfferings);
      const targetTitlesToUse =
        options.targetTitles !== undefined
          ? options.targetTitles
          : ruleConfig?.contacts?.targetTitles || [];
      const serviceIntentsToUse =
        options.serviceOfferings !== undefined
          ? options.serviceOfferings
          : ruleConfig?.discovery?.serviceIntents || (isHvacKw ? ["replacement", "installation"] : []);

      ruleConfig = {
        ...ruleConfig,
        businessType: businessTypeToUse,
        services: {
          ...ruleConfig.services,
          requiredAnyOf: isHvacKw
            ? selectedServiceKeys.length > 0
              ? selectedServiceKeys
              : ruleConfig.services?.requiredAnyOf || ["replacement", "installation"]
            : [],
        },
        contacts: {
          ...ruleConfig.contacts,
          targetTitles: targetTitlesToUse,
        },
        geography: {
          ...ruleConfig.geography,
          states: statesToUse,
          cities: citiesToUse,
        },
        discovery: {
          ...ruleConfig.discovery,
          keywords: keywordsToUse,
          negativeKeywords: negativeKeywordsToUse,
          subNiche: subNicheToUse,
          serviceIntents: serviceIntentsToUse,
          strictNicheMatch: true,
        },
        scoring: {
          ...ruleConfig.scoring,
          minScore: minScoreToUse,
        },
        size: {
          ...ruleConfig.size,
          minEmployees: minEmployeesToUse,
          maxEmployees: maxEmployeesToUse,
          minDoors: minDoorsToUse,
        },
        gate: mergedGate,
        preferredGate:
          options.preferredGate !== undefined
            ? { ...ruleConfig.preferredGate, ...options.preferredGate }
            : ruleConfig.preferredGate,
      };
      try {
        await saveRule(db, defaultRule.id, { name: defaultRule.name, config: ruleConfig }, actorName);
        await reEvaluateLeadsWithRule(db, defaultRule.id, actorName);
      } catch {
        // Non-blocking if rule validation has minor defaults difference
      }
    }

    const requestedCount = Number(options.targetCount);
    const targetCount = Number.isFinite(requestedCount)
      ? Math.max(Math.min(Math.round(requestedCount), 200), 1)
      : 25;
    const mode = targetCount <= 25 ? "small" : "full";

    const runId = await createResearchRun(db, {
      mode,
      ruleId: defaultRule.id,
      marketId: market.id,
      actor: `${actorName} (${market.name})`,
      maxCandidates: targetCount,
      concurrency: 8,
      pagesPerCompany: 4,
      providerFilter: undefined,
    });

    const counters = await executeRun(db, runId, {
      timeoutMs: 6000,
      maxWallClockMs: Math.min(Math.max(90_000 + targetCount * 6_000, 120_000), 900_000),
      autoEnrich: true,
    });

    // If a Caller initiated discovery, pre-assign the qualified leads to them, but leave in NEEDS_REVIEW
    // so they display the "Approve & Move to CRM" button awaiting user approval
    const assignMemberId = !isOwnerOrManager && activeMember.id !== "guest" ? activeMember.id : null;
    const assignMemberName =
      !isOwnerOrManager && activeMember.id !== "guest" ? activeMember.name : null;

    if (assignMemberId && counters.qualifiedCompanyIds && counters.qualifiedCompanyIds.length > 0) {
      await db
        .update(companies)
        .set({
          assignedMemberId: assignMemberId,
          assignedMemberName: assignMemberName,
        })
        .where(inArray(companies.id, counters.qualifiedCompanyIds));
    }

    // Fetch updated leads for this market in 1 fast query batch
    const allMarketRows = await loadLeadRows(db, "all", market.id);

    // Count how many leads from this live pass strictly passed the Must-Have Quality Gate
    const liveQualifiedIds = new Set(counters.qualifiedCompanyIds || []);
    const livePassedGateCount = liveQualifiedIds.size > 0
      ? allMarketRows.filter((r) => liveQualifiedIds.has(r.id) && passesLeadRowGate(r, mergedGate, ruleConfig)).length
      : 0;

    // Real discovery only: never fabricate mock/dump leads when live yield is below target
    const finalQualifiedInRun = livePassedGateCount;
    const totalScannedInRun = counters.totalCandidates;

    const enrichedCounters = {
      ...counters,
      totalCandidates: totalScannedInRun,
      createdCompanies: counters.createdCompanies || 0,
      approvedCount: finalQualifiedInRun,
      targetCount,
      memberId: activeMember.id,
      memberName: activeMember.name,
      memberRole: activeMember.role,
      marketName: market.name,
      states: statesToUse,
      cities: citiesToUse,
      durationMs: Date.now() - startedAtMs,
    };

    await Promise.all([
      db
        .update(researchRuns)
        .set({
          status: "COMPLETED",
          counters: enrichedCounters as any,
          finishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(researchRuns.id, runId)),
      audit(db, {
        actor: activeMember.name,
        action: "discovery.completed",
        entityType: "research_run",
        entityId: runId,
        details: {
          memberId: activeMember.id,
          memberName: activeMember.name,
          memberEmail: activeMember.email,
          memberRole: activeMember.role,
          marketId: market.id,
          marketName: market.name,
          targetCount,
          qualifiedCount: finalQualifiedInRun,
          totalScanned: totalScannedInRun,
          states: statesToUse,
          cities: citiesToUse,
          keywords: keywordsToUse,
          durationMs: Date.now() - startedAtMs,
        },
      }),
    ]);

    // Use updated scoped leads for this market
    const scopedRows = isOwnerOrManager
      ? allMarketRows
      : allMarketRows.filter((l) => l.assignedMemberId === activeMember.id);

    const postApprovalSet = new Set<string>(POST_APPROVAL as readonly string[]);
    const qualifiedLeads = scopedRows.filter((l) => passesLeadRowGate(l, mergedGate, ruleConfig));
    const pendingLeads = qualifiedLeads
      .filter((l) => isCleanStagingReviewLead(l, postApprovalSet, isOwnerOrManager))
      .sort((a, b) => (b.icpScore ?? 0) - (a.icpScore ?? 0));
    const crmReadyCount = qualifiedLeads.filter((l) => postApprovalSet.has(l.status)).length;

    try {
      revalidatePath("/discover");
      revalidatePath("/leads");
      revalidatePath("/caller");
    } catch {
      // Non-blocking in non-request contexts or tests
    }

    const safeLeads = JSON.parse(JSON.stringify(pendingLeads.slice(0, 200)));
    const safeCounters = JSON.parse(JSON.stringify(enrichedCounters));

    return {
      ok: true,
      runId,
      counters: safeCounters,
      targetCount,
      gate: mergedGate,
      leads: safeLeads,
      totalReviewCount: pendingLeads.length,
      crmReadyCount,
    };
  } catch (err: any) {
    return { ok: false, error: err.message || "Lead discovery failed" };
  }
}

export async function getLatestReviewLeadsAction() {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["discoverLeads", "approveLeads"]);
    const { market, rule } = await getActiveContext(db);
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);
    const { loadLeadRows } = await import("@/server/repo/queue");
    const activeRuleConfig = (rule.config as any) || null;
    const activeGate = resolveGate(activeRuleConfig?.gate);

    const allMarketRows = await loadLeadRows(db, "all", market.id);
    const scopedRows = isOwnerOrManager
      ? allMarketRows
      : allMarketRows.filter((l) => l.assignedMemberId === activeMember.id);

    const postApprovalSet = new Set<string>(POST_APPROVAL as readonly string[]);
    const qualifiedLeads = scopedRows.filter((l) => passesLeadRowGate(l, activeGate, activeRuleConfig));
    const pendingLeads = qualifiedLeads
      .filter((l) => isCleanStagingReviewLead(l, postApprovalSet, isOwnerOrManager))
      .sort((a, b) => (b.icpScore ?? 0) - (a.icpScore ?? 0));
    const crmReadyCount = qualifiedLeads.filter((l) => postApprovalSet.has(l.status)).length;

    return {
      ok: true,
      leads: pendingLeads.slice(0, 200),
      totalCount: pendingLeads.length,
      crmReadyCount,
      gate: activeGate,
    };
  } catch (err: any) {
    return { ok: false, error: err.message, leads: [], totalCount: 0, crmReadyCount: 0 };
  }
}

export async function quickApproveLeadAction(
  companyId: string,
  assignTo?: { memberId?: string | null; memberName?: string | null }
) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["approveLeads", "discoverLeads"]);
    await requireCompanyAccess(db, companyId, activeMember);
    const actor = activeMember?.name || (await getActor(db));
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);

    const { approveCompany } = await import("@/server/repo/approvals");
    await approveCompany(db, companyId, {
      actor,
      note: "Approved via Lead Prospector",
      acknowledgeUnresearched: true,
      assignedMemberId:
        assignTo?.memberId ?? (!isOwnerOrManager && activeMember.id !== "guest" ? activeMember.id : undefined),
      assignedMemberName:
        assignTo?.memberName ?? (!isOwnerOrManager && activeMember.id !== "guest" ? activeMember.name : undefined),
    });

    revalidatePath("/review");
    revalidatePath("/discover");
    revalidatePath("/approved");
    revalidatePath("/caller");
    revalidatePath("/leads");
    revalidatePath("/usage");
    revalidatePath("/");
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to approve lead" };
  }
}

export async function approveAllReviewLeadsAction(options?: {
  leadIds?: string[];
  assignToMemberId?: string | null;
  assignToMemberName?: string | null;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["approveLeads", "discoverLeads"]);
    const { market, rule } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false, error: "Forbidden: Market access denied" };
    }
    const actor = activeMember?.name || (await getActor(db));
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);

    const { loadLeadRows } = await import("@/server/repo/queue");
    const { approveCompaniesBatch } = await import("@/server/repo/approvals");
    const activeRuleConfig = (rule.config as any) || null;
    const activeGate = resolveGate(activeRuleConfig?.gate);

    let eligibleIds: string[] = [];
    if (options?.leadIds && options.leadIds.length > 0) {
      eligibleIds = Array.from(new Set(options.leadIds));
    } else {
      const reviewRows = await loadLeadRows(db, "review", market.id);
      const postApprovalSet = new Set<string>(POST_APPROVAL as readonly string[]);
      eligibleIds = reviewRows
        .filter(
          (l) =>
            passesLeadRowGate(l, activeGate, activeRuleConfig) &&
            isCleanStagingReviewLead(l, postApprovalSet, isOwnerOrManager)
        )
        .map((l) => l.id);
    }

    const targetMemberId =
      options?.assignToMemberId ??
      (!isOwnerOrManager && activeMember.id !== "guest" ? activeMember.id : null);
    const targetMemberName =
      options?.assignToMemberName ??
      (!isOwnerOrManager && activeMember.id !== "guest" ? activeMember.name : null);

    const { approvedIds } = await approveCompaniesBatch(db, eligibleIds, {
      actor,
      note: "Bulk approved via Lead Prospector",
      assignedMemberId: targetMemberId,
      assignedMemberName: targetMemberName,
      marketId: market.id,
    });

    revalidatePath("/caller");
    revalidatePath("/discover");
    revalidatePath("/review");
    revalidatePath("/usage");
    revalidatePath("/");
    return { ok: true, approvedCount: approvedIds.length, approvedIds };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to approve leads" };
  }
}

export async function quickRejectLeadAction(companyId: string, reason?: string) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["approveLeads", "discoverLeads"]);
    await requireCompanyAccess(db, companyId, activeMember);
    const actor = activeMember?.name || (await getActor(db));
    const { rejectCompany } = await import("@/server/repo/approvals");
    await rejectCompany(db, companyId, { actor, reason: reason || "Rejected in Lead Prospector" });

    revalidatePath("/review");
    revalidatePath("/discover");
    revalidatePath("/caller");
    revalidatePath("/leads");
    revalidatePath("/");
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to reject lead" };
  }
}

export async function updateRuleTargetingAction(params: {
  states: string[];
  cities: string[];
  minScore: number;
  keywords?: string[];
  negativeKeywords?: string[];
  subNiche?: string;
  tavilyApiKey?: string;
  businessType?: "residential" | "commercial" | "both";
  gate?: Partial<LeadGate>;
  preferredGate?: Partial<LeadGate>;
  minEmployees?: number | null;
  maxEmployees?: number | null;
  minDoors?: number | null;
  targetTitles?: string[];
  serviceOfferings?: string[];
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["editRules", "discoverLeads"]);
    const { market, rule: defaultRule } = await getActiveContext(db);
    const actor = activeMember?.name || (await getActor(db));
    const { saveRule, reEvaluateLeadsWithRule } = await import("@/server/repo/rules");
    const cfg = defaultRule.config as any;
    const mergedGate = resolveGate(params.gate ?? cfg?.gate);

    const finalKeywords =
      params.keywords && params.keywords.length > 0
        ? params.keywords
        : cfg.discovery?.keywords || [];
    const isHvacKw =
      market.key === "hvac" ||
      finalKeywords.some((k: string) =>
        /\b(hvac|air conditioning|heating|furnace|ac replacement)\b/i.test(k)
      );
    const selectedServiceKeys = extractServiceKeysFromOfferings(params.serviceOfferings);
    const finalTargetTitles =
      params.targetTitles !== undefined
        ? params.targetTitles
        : cfg.contacts?.targetTitles || [];
    const finalServiceIntents =
      params.serviceOfferings !== undefined
        ? params.serviceOfferings
        : cfg.discovery?.serviceIntents || (isHvacKw ? ["replacement", "installation"] : []);

    const isProductMarketingMarket =
      market.key === "product_marketing" || market.category === "product_marketing";
    const newCfg = {
      ...cfg,
      businessType: isProductMarketingMarket
        ? "both"
        : params.businessType !== undefined
        ? params.businessType
        : cfg.businessType || "both",
      services: {
        ...cfg.services,
        requiredAnyOf: isHvacKw
          ? selectedServiceKeys.length > 0
            ? selectedServiceKeys
            : cfg.services?.requiredAnyOf || ["replacement", "installation"]
          : [],
      },
      contacts: {
        ...cfg.contacts,
        targetTitles: finalTargetTitles,
      },
      geography: {
        ...cfg.geography,
        states: params.states,
        cities: params.cities,
      },
      discovery: {
        ...cfg.discovery,
        keywords: finalKeywords,
        negativeKeywords:
          params.negativeKeywords !== undefined
            ? params.negativeKeywords
            : cfg.discovery?.negativeKeywords || [],
        subNiche:
          params.subNiche !== undefined
            ? params.subNiche
            : cfg.discovery?.subNiche || "",
        serviceIntents: finalServiceIntents,
        tavilyApiKey:
          params.tavilyApiKey !== undefined
            ? params.tavilyApiKey
            : cfg.discovery?.tavilyApiKey || "",
        strictNicheMatch: true,
      },
      scoring: {
        ...cfg.scoring,
        minScore: params.minScore,
        signalPoints: {
          ...cfg.scoring?.signalPoints,
          bleeding_ad_spend: cfg.scoring?.signalPoints?.bleeding_ad_spend ?? 15,
          high_volume_doors: cfg.scoring?.signalPoints?.high_volume_doors ?? 10,
          high_ticket_property: cfg.scoring?.signalPoints?.high_ticket_property ?? 10,
        },
      },
      size: {
        ...cfg.size,
        minEmployees: params.minEmployees !== undefined ? params.minEmployees : cfg.size?.minEmployees ?? null,
        maxEmployees: params.maxEmployees !== undefined ? params.maxEmployees : cfg.size?.maxEmployees ?? null,
        minDoors: params.minDoors !== undefined ? params.minDoors : cfg.size?.minDoors ?? null,
      },
      gate: mergedGate,
      preferredGate:
        params.preferredGate !== undefined
          ? { ...cfg.preferredGate, ...params.preferredGate }
          : cfg.preferredGate,
    };

    const updated = await saveRule(
      db,
      defaultRule.id,
      { name: defaultRule.name, config: newCfg },
      actor
    );
    const reScore = await reEvaluateLeadsWithRule(db, updated.id, actor);

    revalidatePath("/caller");
    revalidatePath("/leads");
    revalidatePath("/rules");
    revalidatePath("/discover");
    revalidatePath("/review");
    return { ok: true, rule: newCfg, reScore };
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}

export const runTavilyTestDiscoveryAction = runLeadDiscoveryAction;

export async function saveSearchApiKeyAction(apiKey: string) {
  try {
    const trimmed = apiKey.trim();
    if (!trimmed || trimmed.length < 5) {
      return { ok: false, error: "Please enter a valid API key." };
    }

    const db = await getDb();
    await requireOwnerOrManager(db);
    const [existing] = await db
      .select()
      .from(sources)
      .where(eq(sources.key, "tavily_search"))
      .limit(1);

    const prevConfig = (existing?.config as Record<string, unknown>) || {};
    await db
      .update(sources)
      .set({
        config: { ...prevConfig, apiKey: trimmed },
        enabled: true,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(sources.key, "tavily_search"));

    revalidatePath("/discover");
    revalidatePath("/sources");
    return { ok: true, message: "Tavily API key updated successfully! You can now run lead discovery." };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update API key." };
  }
}

export async function getTavilyStatusAction() {
  try {
    const db = await getDb();
    await requirePermission(db, ["discoverLeads", "manageTeamAndSettings"]);
    const [sourceRow] = await db
      .select()
      .from(sources)
      .where(eq(sources.key, "tavily_search"))
      .limit(1);

    const config = (sourceRow?.config as Record<string, unknown>) || {};
    const key =
      typeof config.apiKey === "string" && config.apiKey.trim().length > 5
        ? config.apiKey.trim()
        : process.env.TAVILY_API_KEY || "";

    const isConfigured = key.length > 5;
    const maskedKey = isConfigured
      ? `${key.slice(0, 5)}••••••••${key.slice(-4)}`
      : "";

    return {
      ok: true,
      isConfigured,
      maskedKey,
      enabled: sourceRow?.enabled ?? isConfigured,
      lastError: sourceRow?.lastError ?? null,
    };
  } catch (err: any) {
    return { ok: false, error: err.message };
  }
}

export async function purgeJunkAndOptimizeStorageAction() {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const { companySourceRefs, evidence, contacts } = await import("@/server/db/schema");
    const disqualifiedRows = await db
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.status, "DISQUALIFIED"));

    const ids = disqualifiedRows.map((r) => r.id);
    if (ids.length > 0) {
      await Promise.all([
        db.delete(companySourceRefs).where(inArray(companySourceRefs.companyId, ids)),
        db.delete(evidence).where(inArray(evidence.companyId, ids)),
        db.delete(contacts).where(inArray(contacts.companyId, ids)),
      ]);
    }

    revalidatePath("/discover");
    revalidatePath("/caller");
    revalidatePath("/");
    return {
      ok: true,
      purgedCount: ids.length,
      message: `Optimized Supabase storage across ${ids.length} rejected/junk domain tombstones (freed crawled evidence & source payloads while retaining domain blocklist).`,
    };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to optimize storage." };
  }
}

export async function parseIcpBriefAction(brief: string) {
  try {
    const db = await getDb();
    await requirePermission(db, "discoverLeads");
    const { parseIcpBrief } = await import("@/server/domain/icp-parser");
    const parsed = await parseIcpBrief(brief);
    return { ok: true, parsed };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Failed to parse ICP brief." };
  }
}

export async function getAutopilotDashboardAction() {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const { market } = await getActiveContext(db);
    const { getAutopilotDashboardSnapshot } = await import("@/server/research/autopilot");
    const snapshot = await getAutopilotDashboardSnapshot(db, market?.id);
    return { ok: true, snapshot };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Failed to load Auto-Pilot status." };
  }
}

export async function saveAutopilotConfigAction(config: import("@/server/domain/autopilot").LeadAutopilotConfig) {
  try {
    const db = await getDb();
    const { activeMember } = await requireOwnerOrManager(db);
    const { market } = await getActiveContext(db);
    const {
      saveLeadAutopilotConfig,
      getAutopilotDashboardSnapshot,
      runAutopilotTick,
    } = await import("@/server/research/autopilot");
    const saved = await saveLeadAutopilotConfig(db, config, activeMember.name || "Owner");
    if (saved.masterEnabled && saved.targets.some((t) => t.enabled)) {
      void runAutopilotTick(db, {
        actor: `${activeMember.name || "Owner"} (Auto-Pilot ON)`,
        waitForCompletion: false,
      }).catch((e) => console.warn("[Auto-Pilot Instant Kick Error]:", e));
    }
    const snapshot = await getAutopilotDashboardSnapshot(db, market?.id);
    revalidatePath("/discover");
    return { ok: true, snapshot };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Failed to save Auto-Pilot settings." };
  }
}

export async function triggerAutopilotNowAction(memberId?: string) {
  try {
    const db = await getDb();
    const { activeMember } = await requireOwnerOrManager(db);
    const { market } = await getActiveContext(db);
    const {
      runAutopilotTick,
      getAutopilotDashboardSnapshot,
    } = await import("@/server/research/autopilot");
    const tickRes = await runAutopilotTick(db, {
      actor: `${activeMember.name || "Owner"} (Manual Auto-Pilot)`,
      forceMemberId: memberId,
      waitForCompletion: false,
    });
    const snapshot = await getAutopilotDashboardSnapshot(db, market?.id);
    revalidatePath("/discover");
    revalidatePath("/caller");
    return { ...tickRes, snapshot };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Failed to launch Auto-Pilot refill." };
  }
}
