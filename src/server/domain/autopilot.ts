export interface CallerAutopilotTarget {
  memberId: string;
  memberName: string;
  enabled: boolean;
  marketId: string;
  /** Automatically trigger refill when caller's untouched CRM queue is <= this count (e.g. 0 or 5). */
  triggerBelowFresh: number;
  /** Target number of fresh leads to top up into caller's queue (e.g. 100). */
  targetBatchCount: number;
  /** Strict minimum ICP score threshold (e.g. 75 or 80). */
  minIcpScore: number;
  /** Automatically promote qualified leads directly into caller CRM queue. */
  autoApproveToCrm: boolean;
  /** Minimum minutes between automatic discovery cycles for safety. */
  cooldownMinutes: number;
  /** Optional PKT (UTC+5) hour (0-23) when caller starts shift — Auto-Pilot tops up 1h before shift even above trigger threshold. */
  preShiftHourPkt?: number | null;
  /** Track whether current refill cycle actually reached targetBatchCount (prevents partial 18/100 stalls). */
  cycleTargetMet?: boolean;
  lastTriggeredAt?: string | null;
  lastRunId?: string | null;
  lastStatus?: "IDLE" | "RUNNING" | "COMPLETED" | "FAILED" | "EXHAUSTED" | null;
  lastMessage?: string | null;
}

export interface LeadAutopilotConfig {
  masterEnabled: boolean;
  targets: CallerAutopilotTarget[];
}

export const DEFAULT_LEAD_AUTOPILOT_CONFIG: LeadAutopilotConfig = {
  masterEnabled: false,
  targets: [],
};

export function normalizeLeadAutopilotConfig(raw: unknown): LeadAutopilotConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_LEAD_AUTOPILOT_CONFIG, targets: [] };
  }
  const obj = raw as Record<string, any>;
  const targetsIn = Array.isArray(obj.targets) ? obj.targets : [];
  const seenMember = new Set<string>();
  const cleanTargets: CallerAutopilotTarget[] = [];

  for (const item of targetsIn) {
    if (!item || typeof item !== "object" || typeof item.memberId !== "string" || !item.memberId.trim()) {
      continue;
    }
    if (seenMember.has(item.memberId)) continue;
    seenMember.add(item.memberId);

    const triggerRaw = Number(item.triggerBelowFresh);
    const batchRaw = Number(item.targetBatchCount);
    const scoreRaw = Number(item.minIcpScore);
    const cooldownRaw = Number(item.cooldownMinutes);
    const shiftHourRaw =
      item.preShiftHourPkt === null || item.preShiftHourPkt === undefined || item.preShiftHourPkt === ""
        ? null
        : Number(item.preShiftHourPkt);

    cleanTargets.push({
      memberId: item.memberId.trim(),
      memberName: typeof item.memberName === "string" && item.memberName.trim() ? item.memberName.trim() : item.memberId,
      enabled: Boolean(item.enabled),
      marketId: typeof item.marketId === "string" ? item.marketId.trim() : "",
      triggerBelowFresh: Number.isFinite(triggerRaw) ? Math.max(0, Math.min(100, Math.round(triggerRaw))) : 0,
      targetBatchCount: Number.isFinite(batchRaw) ? Math.max(5, Math.min(200, Math.round(batchRaw))) : 100,
      minIcpScore: Number.isFinite(scoreRaw) ? Math.max(40, Math.min(95, Math.round(scoreRaw))) : 75,
      autoApproveToCrm: item.autoApproveToCrm !== false,
      cooldownMinutes: Number.isFinite(cooldownRaw) ? Math.max(5, Math.min(1440, Math.round(cooldownRaw))) : 20,
      preShiftHourPkt:
        shiftHourRaw !== null && Number.isFinite(shiftHourRaw)
          ? Math.max(0, Math.min(23, Math.round(shiftHourRaw)))
          : null,
      cycleTargetMet: Boolean(item.cycleTargetMet),
      lastTriggeredAt: typeof item.lastTriggeredAt === "string" ? item.lastTriggeredAt : null,
      lastRunId: typeof item.lastRunId === "string" ? item.lastRunId : null,
      lastStatus:
        item.lastStatus === "RUNNING" ||
        item.lastStatus === "COMPLETED" ||
        item.lastStatus === "FAILED" ||
        item.lastStatus === "EXHAUSTED"
          ? item.lastStatus
          : "IDLE",
      lastMessage: typeof item.lastMessage === "string" ? item.lastMessage : null,
    });
  }

  return {
    masterEnabled: Boolean(obj.masterEnabled),
    targets: cleanTargets,
  };
}
