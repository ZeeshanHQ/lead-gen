/**
 * Sales funnel analytics engine.
 *
 * Pure functions only (no DB, no React) so the numbers are deterministic and unit
 * testable. The analytics page feeds this raw audit events + CRM leads; the CRM and
 * the funnel agree because both use the definitions in `call-outcomes.ts`.
 *
 * Two levels of measurement are kept strictly separate:
 *  - LEAD level: "how many unique companies reached each stage" (the funnel)
 *  - DIAL level: "how many call attempts ended in each outcome" (rates, timing)
 */

import {
  ALL_OUTCOME_KEYS,
  CALL_STATUS_DEFS,
  deriveCallStatus,
  extractFollowUp,
  isFollowUpOverdue,
  lifecycleDepthFloor,
  outcomeKeyFromEnum,
  parseCallLog,
  parseNoteTimestamp,
  refineConnectedOutcome,
  type CallOutcomeKey,
  type CallStatusKey,
  type FunnelDepth,
} from "./call-outcomes";
import {
  CALLER_TIMEZONE,
  US_TZ_GROUPS,
  wallClock,
  zonedDayKey,
  zonedDayLabel,
  zoneForState,
  type UsTimezoneGroup,
} from "./call-time";
import type { DealStage } from "../db/schema";
import {
  deriveEmailStage,
  EMAIL_STAGE_DEFS,
  type EmailStageKey,
} from "./email-outreach";

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export interface FunnelLead {
  id: string;
  name: string;
  state: string | null;
  status: string;
  notes: string | null;
  facts?: Record<string, unknown> | null;
  nextFollowUp?: string | null;
  icpScore: number | null;
  assignedMemberId: string | null;
  createdAtMs: number | null;
  updatedAtMs?: number | null;
  qualificationStatus?: string | null;
  dealStage?: string | null;
  dealValueUsd?: number | null;
}

export interface FunnelMember {
  id: string;
  name: string;
  email: string;
  title: string;
}

export interface FunnelMeetingInput {
  id: string;
  companyId: string;
  status: string;
  meetingAtMs: number;
  platform?: string | null;
}

export interface EmailRepRow {
  id: string;
  name: string;
  title: string;
  assignedLeads: number;
  untouchedLeft: number;
  emailedLeads: number;
  repliedLeads: number;
  interestedLeads: number;
  overdueFollowUps: number;
  emailsLogged: number;
  activeDemosBooked: number;
  replyRate: number;
}

export interface EmailFunnelResult {
  pool: number;
  totalPool: number;
  stageCounts: Record<EmailStageKey, number>;
  stages: Array<{
    id: string;
    label: string;
    description: string;
    count: number;
    pctOfPool: number;
    stepPct: number;
    hex: string;
  }>;
  activity: {
    totalLogged: number;
    emailedLeads: number;
    untouchedLeads: number;
    repliedLeads: number;
    interestedLeads: number;
    activeDemosBooked: number;
    historicalDemoEvents: number;
    bouncedLeads: number;
    declinedLeads: number;
    replyRate: number;
    interestRate: number;
    demoRate: number;
  };
  followUps: {
    scheduled: number;
    overdue: number;
  };
  meetings: {
    activeBooked: number;
    scheduledPending: number;
    attended: number;
    noShow: number;
    cancelled: number;
    showRate: number | null;
  };
  reps: EmailRepRow[];
  daily: Array<{
    dayKey: string;
    dayLabel: string;
    logged: number;
    replied: number;
    demos: number;
  }>;
  dealStageCounts: Record<DealStage, number>;
  activeDealCount: number;
  totalDealValueUsd: number;
}

/** A call recorded in the audit log (authoritative timestamp). */
export interface AuditCallInput {
  id: string;
  actor: string;
  companyId: string | null;
  callOutcome: string;
  notes: string;
  createdAtMs: number;
}

export type Timeframe =
  | "ALL"
  | "TODAY"
  | "YESTERDAY"
  | "LAST_7_DAYS"
  | "LAST_14_DAYS"
  | "LAST_30_DAYS"
  | "CUSTOM";
export type Scope = "ALL" | "UNASSIGNED" | string;

export interface FunnelFilters {
  scope: Scope;
  timeframe: Timeframe;
  nowMs: number;
  customDays?: number;
}

// ---------------------------------------------------------------------------
// Normalised events
// ---------------------------------------------------------------------------

export interface CallEvent {
  id: string;
  companyId: string;
  actor: string;
  memberId: string | null;
  outcome: CallOutcomeKey;
  atMs: number;
  /** "audit" has an exact timestamp. "note" is rebuilt from the notes text (legacy). */
  source: "audit" | "note";
}

function resolveMemberId(
  actor: string,
  members: FunnelMember[],
  fallbackAssigned: string | null
): string | null {
  const a = actor.trim().toLowerCase();
  if (a) {
    const hit = members.find((m) => m.name.toLowerCase() === a || m.email.toLowerCase() === a);
    if (hit) return hit.id;
  }
  return fallbackAssigned;
}

/**
 * Audit events are authoritative. A lead's notes are only used as a fallback for
 * leads that have NO audit events at all (legacy data), which prevents double counting.
 */
export function buildCallEvents(
  leads: FunnelLead[],
  audit: AuditCallInput[],
  members: FunnelMember[],
  nowMs: number = Date.now()
): CallEvent[] {
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const events: CallEvent[] = [];

  // Group audit events by companyId (newest first to pair with parseCallLog which is newest first)
  const auditsByCompany = new Map<string, Array<AuditCallInput & { resolvedOutcome: CallOutcomeKey }>>();
  for (const a of audit) {
    if (!a.companyId) continue;
    const lead = leadById.get(a.companyId);
    if (!lead) continue;
    const rawOutcome = outcomeKeyFromEnum(a.callOutcome);
    if (!rawOutcome) continue;
    const resolvedOutcome =
      rawOutcome === "CONNECTED" && a.notes
        ? refineConnectedOutcome(a.notes) ?? rawOutcome
        : rawOutcome;
    const list = auditsByCompany.get(a.companyId) ?? [];
    list.push({ ...a, resolvedOutcome });
    auditsByCompany.set(a.companyId, list);
  }
  for (const list of auditsByCompany.values()) {
    list.sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  for (const lead of leads) {
    const derived = deriveCallStatus(lead);
    const noteLogs = parseCallLog(lead.notes);
    const leadAudits = auditsByCompany.get(lead.id) ?? [];

    // If a lead has notes and its derived status is UNTOUCHED (e.g., reset to Ready to Call),
    // it has 0 active call events.
    if (derived.key === "UNTOUCHED" && lead.notes !== null && lead.notes !== undefined) {
      continue;
    }

    if (noteLogs.length > 0) {
      let hasDerivedMatch = false;
      for (const [idx, entry] of noteLogs.entries()) {
        if (entry.outcome === derived.key) hasDerivedMatch = true;
        const matchedAudit = leadAudits[idx];
        const actorName = entry.author || matchedAudit?.actor || "Caller";
        const memberId =
          resolveMemberId(actorName, members, null) ?? lead.assignedMemberId;
        if (matchedAudit) {
          events.push({
            id: matchedAudit.id,
            companyId: lead.id,
            actor: actorName,
            memberId,
            outcome: entry.outcome,
            atMs: Number.isFinite(matchedAudit.createdAtMs) ? matchedAudit.createdAtMs : nowMs,
            source: "audit",
          });
        } else {
          const ts =
            parseNoteTimestamp(entry.timestampRaw, nowMs) ??
            lead.updatedAtMs ??
            lead.createdAtMs ??
            nowMs;
          events.push({
            id: `${lead.id}#${idx}`,
            companyId: lead.id,
            actor: actorName,
            memberId,
            outcome: entry.outcome,
            atMs: Number.isFinite(ts) ? ts : nowMs,
            source: "note",
          });
        }
      }
      const maxLoggedDepth = Math.max(...noteLogs.map((n) => CALL_STATUS_DEFS[n.outcome].depth));
      if (!hasDerivedMatch && derived.key !== "UNTOUCHED" && derived.def.depth > maxLoggedDepth) {
        const assignedMember = lead.assignedMemberId
          ? members.find((m) => m.id === lead.assignedMemberId)
          : undefined;
        const fallbackTs = lead.updatedAtMs ?? nowMs;
        events.push({
          id: `${lead.id}#derived-upgrade`,
          companyId: lead.id,
          actor: assignedMember?.name || "Caller",
          memberId: lead.assignedMemberId,
          outcome: derived.key,
          atMs: Number.isFinite(fallbackTs) ? fallbackTs : nowMs,
          source: "note",
        });
      }
      continue;
    }

    if (leadAudits.length > 0) {
      let maxAuditDepth = 0;
      for (const a of leadAudits) {
        maxAuditDepth = Math.max(maxAuditDepth, CALL_STATUS_DEFS[a.resolvedOutcome].depth);
        events.push({
          id: a.id,
          companyId: lead.id,
          actor: a.actor,
          memberId: lead.assignedMemberId ?? resolveMemberId(a.actor, members, lead.assignedMemberId),
          outcome: a.resolvedOutcome,
          atMs: Number.isFinite(a.createdAtMs) ? a.createdAtMs : nowMs,
          source: "audit",
        });
      }
      if (derived.key !== "UNTOUCHED" && derived.def.depth > maxAuditDepth) {
        const assignedMember = lead.assignedMemberId
          ? members.find((m) => m.id === lead.assignedMemberId)
          : undefined;
        const fallbackTs = lead.updatedAtMs ?? nowMs;
        events.push({
          id: `${lead.id}#derived-audit-upgrade`,
          companyId: lead.id,
          actor: assignedMember?.name || "Caller",
          memberId: lead.assignedMemberId,
          outcome: derived.key,
          atMs: Number.isFinite(fallbackTs) ? fallbackTs : nowMs,
          source: "note",
        });
      }
      continue;
    }

    // If a lead was updated in CRM (status changed, smart qualification fields filled, or follow-up set)
    // without a separate call log entry yet, synthesize the call event so CRM and Funnel Analytics
    // always agree 100% on dialed, answered, connected, and booked counts.
    if (derived.key !== "UNTOUCHED") {
      const assignedMember = lead.assignedMemberId
        ? members.find((m) => m.id === lead.assignedMemberId)
        : undefined;
      const fallbackTs = lead.updatedAtMs ?? lead.createdAtMs ?? nowMs;
      events.push({
        id: `${lead.id}#derived`,
        companyId: lead.id,
        actor: assignedMember?.name || "Caller",
        memberId: lead.assignedMemberId,
        outcome: derived.key,
        atMs: Number.isFinite(fallbackTs) ? fallbackTs : nowMs,
        source: "note",
      });
    }
  }

  return events.sort((a, b) => a.atMs - b.atMs);
}

// ---------------------------------------------------------------------------
// Output types
// ---------------------------------------------------------------------------

export interface FunnelLeak {
  key: string;
  label: string;
  count: number;
  /** Outcome / status key whose color should be used for this leak. */
  colorKey: CallStatusKey;
  /** Query value for the CRM deep link (?status=...). */
  crmFilter?: string;
}

export interface FunnelStage {
  id: "POOL" | "DIALED" | "ANSWERED" | "OWNER" | "MEETING";
  label: string;
  description: string;
  count: number;
  pctOfPool: number;
  /** Conversion from the previous stage (100 for the first stage). */
  stepPct: number;
  lost: number;
  leaks: FunnelLeak[];
  hex: string;
}

export interface HourStat {
  hour: number;
  dials: number;
  human: number;
  owner: number;
  meetings: number;
  rate: number;
}

export interface GoldenWindow {
  startHour: number;
  endHour: number;
  dials: number;
  human: number;
  rate: number;
}

export interface DailyPoint {
  dayKey: string;
  dayLabel: string;
  dials: number;
  human: number;
  owner: number;
  meetings: number;
}

export interface CallerRow {
  id: string;
  name: string;
  title: string;
  assignedLeads: number;
  untouchedLeft: number;
  overdueFollowUps: number;
  dials: number;
  human: number;
  owner: number;
  /** Historical MEETING_BOOKED call events in the selected period. */
  meetings: number;
  /** Active CRM leads assigned to this caller whose current status is MEETING_BOOKED. */
  activeMeetings: number;
  noAnswer: number;
  gatekeeper: number;
  notInterested: number;
  pickRate: number;
  ownerRate: number;
  closeRate: number;
  lastCallMs: number | null;
}

export interface TierRow {
  id: "A" | "B" | "C";
  label: string;
  range: string;
  leads: number;
  dialed: number;
  answered: number;
  owner: number;
  meetings: number;
  answerRate: number;
  meetingRate: number;
}

export interface ZoneLeadCount {
  groupId: UsTimezoneGroup["id"];
  total: number;
  untouched: number;
  retry: number;
}

export interface FunnelResult {
  pool: number;
  totalPool: number;
  stages: FunnelStage[];
  outcomeCounts: Record<CallOutcomeKey, number>;
  /** Mutually exclusive: every lead in the pool has exactly one current status. */
  statusCounts: Record<CallStatusKey, number>;
  /** Phase 6: Deal Stage breakdown across leads in the analyzed pool. */
  dealStageCounts: Record<DealStage, number>;
  activeDealCount: number;
  totalDealValueUsd: number;
  dial: {
    total: number;
    human: number;
    owner: number;
    /** Active CRM leads currently at MEETING_BOOKED (matches CRM & Kanban). */
    meetings: number;
    /** Historical count of MEETING_BOOKED dial events logged in timeframe. */
    historicalMeetingEvents: number;
    pickRate: number;
    ownerRate: number;
    closeRate: number;
    dialsPerOwner: number;
    dialsPerMeeting: number;
    avgAttempts: number;
    dialedLeads: number;
    /** Null when zero meetings have been marked Held/Attended or No-Show yet (never fake 100%). */
    meetingShowRate: number | null;
    meetingsAttended: number;
    meetingsNoShow: number;
    meetingsScheduledPending: number;
    meetingsCancelled: number;
  };
  followUps: {
    scheduled: number;
    overdue: number;
    ownerNoNextStep: number;
  };
  attemptLadder: Array<{ attempt: string; dials: number; human: number; owner: number; rate: number }>;
  daily: DailyPoint[];
  timing: {
    prospectHours: HourStat[];
    callerHours: HourStat[];
    prospectDials: number;
    unknownZoneDials: number;
    golden: GoldenWindow | null;
    weakest: GoldenWindow | null;
    confidence: "NONE" | "LOW" | "MEDIUM" | "HIGH";
    zoneLeads: ZoneLeadCount[];
    overallRate: number;
  };
  callers: CallerRow[];
  tiers: TierRow[];
  quality: {
    auditCalls: number;
    legacyNoteCalls: number;
    leadsMissingState: number;
  };
}

const MIN_WINDOW_DIALS = 8;
const BUSINESS_START = 7;
const BUSINESS_END = 19; // exclusive

function pct(n: number, d: number): number {
  return d > 0 ? Math.round((n / d) * 100) : 0;
}

function emptyOutcomeCounts(): Record<CallOutcomeKey, number> {
  return Object.fromEntries(ALL_OUTCOME_KEYS.map((k) => [k, 0])) as Record<CallOutcomeKey, number>;
}

function timeframeRange(
  tf: Timeframe,
  nowMs: number,
  customDays?: number
): { from: number; to: number } | null {
  if (tf === "ALL") return null;
  const todayKey = zonedDayKey(nowMs, CALLER_TIMEZONE);
  const startOfToday = Date.parse(`${todayKey}T00:00:00+05:00`);
  const DAY = 86400000;
  if (tf === "TODAY") return { from: startOfToday, to: Infinity };
  if (tf === "YESTERDAY") return { from: startOfToday - DAY, to: startOfToday };
  if (tf === "LAST_7_DAYS") return { from: startOfToday - 6 * DAY, to: Infinity };
  if (tf === "LAST_14_DAYS") return { from: startOfToday - 13 * DAY, to: Infinity };
  if (tf === "CUSTOM") {
    const days = Math.max(1, Math.min(365, Math.round(customDays || 7)));
    return { from: startOfToday - (days - 1) * DAY, to: Infinity };
  }
  return { from: startOfToday - 29 * DAY, to: Infinity };
}

function windowFromHours(hours: HourStat[], overallRate: number): {
  best: GoldenWindow | null;
  worst: GoldenWindow | null;
} {
  const K = 6;
  const prior = overallRate > 0 ? overallRate / 100 : 0.3;
  let best: (GoldenWindow & { score: number }) | null = null;
  let worst: (GoldenWindow & { score: number }) | null = null;
  for (let h = BUSINESS_START; h < BUSINESS_END - 1; h++) {
    const a = hours[h]!;
    const b = hours[h + 1]!;
    const dials = a.dials + b.dials;
    if (dials < MIN_WINDOW_DIALS) continue;
    const human = a.human + b.human;
    const score = (human + prior * K) / (dials + K);
    const cand = { startHour: h, endHour: h + 2, dials, human, rate: pct(human, dials), score };
    if (!best || score > best.score) best = cand;
    if (!worst || score < worst.score) worst = cand;
  }
  if (best && worst && best.startHour === worst.startHour) worst = null;
  const strip = (w: (GoldenWindow & { score: number }) | null): GoldenWindow | null =>
    w ? { startHour: w.startHour, endHour: w.endHour, dials: w.dials, human: w.human, rate: w.rate } : null;
  return { best: strip(best), worst: strip(worst) };
}

// ---------------------------------------------------------------------------
// Main computation
// ---------------------------------------------------------------------------

export function computeFunnel(
  allLeads: FunnelLead[],
  events: CallEvent[],
  members: FunnelMember[],
  filters: FunnelFilters,
  structuredMeetings: FunnelMeetingInput[] = []
): FunnelResult {
  const { scope, timeframe, nowMs, customDays } = filters;
  const range = timeframeRange(timeframe, nowMs, customDays);

  const scopedAllLeads = allLeads.filter((l) => {
    if (scope === "ALL") return true;
    if (scope === "UNASSIGNED") return !l.assignedMemberId;
    return l.assignedMemberId === scope;
  });
  const totalLifetimePool = scopedAllLeads.length;
  const scopedAllIds = new Set(scopedAllLeads.map((l) => l.id));

  const inRange = (e: CallEvent) => !range || (e.atMs >= range.from && e.atMs < range.to);
  const scopedEvents = events.filter((e) => scopedAllIds.has(e.companyId) && inRange(e));
  const dialedInPeriodIds = new Set(scopedEvents.map((e) => e.companyId));

  const poolLeads = scopedAllLeads.filter((l) => {
    if (timeframe === "ALL" || !range) return true;
    const createdInPeriod = l.createdAtMs ? l.createdAtMs >= range.from && l.createdAtMs < range.to : false;
    const updatedInPeriod = l.updatedAtMs ? l.updatedAtMs >= range.from && l.updatedAtMs < range.to : false;
    const dialedInPeriod = dialedInPeriodIds.has(l.id);
    return createdInPeriod || updatedInPeriod || dialedInPeriod;
  });
  const poolIds = new Set(poolLeads.map((l) => l.id));
  const leadById = new Map(allLeads.map((l) => [l.id, l]));

  // ---- lead level ---------------------------------------------------------
  // Keep lead-level funnel stages strictly synchronized with authoritative current CRM state
  // so that leads downgraded/reset out of MEETING_BOOKED never inflate active booked counts.
  const perLead = new Map<
    string,
    { depth: FunnelDepth; attempts: number; last: CallStatusKey | null }
  >();
  for (const e of scopedEvents) {
    const cur = perLead.get(e.companyId) ?? { depth: 0 as FunnelDepth, attempts: 0, last: null };
    const d = CALL_STATUS_DEFS[e.outcome].depth;
    cur.depth = Math.max(cur.depth, d) as FunnelDepth;
    cur.attempts += 1;
    cur.last = e.outcome;
    perLead.set(e.companyId, cur);
  }
  for (const l of poolLeads) {
    const derived = deriveCallStatus(l);
    const floor = derived.def.depth;
    const cur = perLead.get(l.id) ?? { depth: 0 as FunnelDepth, attempts: 0, last: null };
    if (timeframe === "ALL") {
      // Exact 1:1 CRM status reconciliation
      cur.depth = floor;
      cur.last = derived.key;
    } else {
      if (floor === 0) {
        cur.depth = 0 as FunnelDepth;
        cur.last = "UNTOUCHED";
      } else {
        // Never report a lead as currently Meeting Booked if CRM status moved back below depth 4
        if (cur.depth === 4 && floor < 4) {
          cur.depth = floor;
        } else if (floor > cur.depth) {
          cur.depth = floor;
        }
        cur.last = cur.last || derived.key;
      }
    }
    perLead.set(l.id, cur);
  }

  const pool = poolLeads.length;
  let dialedLeads = 0;
  let answeredLeads = 0;
  let ownerLeads = 0;
  let meetingLeads = 0;
  const leakNoAnswer = { NO_ANSWER: 0, CALL_COMPLETED: 0, WRONG_NUMBER: 0, other: 0 };
  let gatekeeperOnly = 0;
  let gatekeeperWithFollowUp = 0;
  let ownerDeclined = 0;
  let ownerOpenWithNext = 0;
  let ownerOpenNoNext = 0;

  for (const l of poolLeads) {
    const info = perLead.get(l.id);
    if (!info || info.depth === 0) continue;
    const followUp = extractFollowUp(l.notes);
    if (info.depth >= 1) dialedLeads++;
    if (info.depth >= 2) answeredLeads++;
    if (info.depth >= 3) ownerLeads++;
    if (info.depth >= 4) meetingLeads++;

    if (info.depth === 1) {
      const last = info.last;
      if (last === "NO_ANSWER") leakNoAnswer.NO_ANSWER++;
      else if (last === "CALL_COMPLETED") leakNoAnswer.CALL_COMPLETED++;
      else if (last === "WRONG_NUMBER") leakNoAnswer.WRONG_NUMBER++;
      else leakNoAnswer.other++;
    } else if (info.depth === 2) {
      gatekeeperOnly++;
      if (followUp) gatekeeperWithFollowUp++;
    } else if (info.depth === 3) {
      if (info.last === "NOT_INTERESTED") ownerDeclined++;
      else if (followUp) ownerOpenWithNext++;
      else ownerOpenNoNext++;
    }
  }

  const stage = (
    id: FunnelStage["id"],
    label: string,
    description: string,
    count: number,
    prev: number | null,
    hex: string,
    leaks: FunnelLeak[]
  ): FunnelStage => ({
    id,
    label,
    description,
    count,
    pctOfPool: pct(count, pool),
    stepPct: prev === null ? 100 : pct(count, prev),
    lost: prev === null ? 0 : Math.max(0, prev - count),
    leaks: leaks.filter((x) => x.count > 0),
    hex,
  });

  const stages: FunnelStage[] = [
    stage("POOL", "Leads in CRM", "Every lead in the selected scope.", pool, null, "#71717a", []),
    stage(
      "DIALED",
      "Dialed at least once",
      "Unique leads with one or more logged calls.",
      dialedLeads,
      pool,
      CALL_STATUS_DEFS.NO_ANSWER.hex,
      [
        {
          key: "untouched",
          label: "Not called yet",
          count: pool - dialedLeads,
          colorKey: "UNTOUCHED",
          crmFilter: "UNTOUCHED",
        },
      ]
    ),
    stage(
      "ANSWERED",
      "A human answered",
      "A person picked up (front desk or owner).",
      answeredLeads,
      dialedLeads,
      CALL_STATUS_DEFS.GATEKEEPER_BLOCKED.hex,
      [
        {
          key: "na",
          label: "Only No Answer",
          count: leakNoAnswer.NO_ANSWER,
          colorKey: "NO_ANSWER",
          crmFilter: "NO_ANSWER",
        },
        {
          key: "vm",
          label: "Only Voicemail",
          count: leakNoAnswer.CALL_COMPLETED,
          colorKey: "CALL_COMPLETED",
          crmFilter: "VOICEMAIL",
        },
        {
          key: "wn",
          label: "Wrong Number",
          count: leakNoAnswer.WRONG_NUMBER,
          colorKey: "WRONG_NUMBER",
          crmFilter: "WRONG_NUMBER",
        },
        {
          key: "other",
          label: "Dialed, outcome not logged",
          count: leakNoAnswer.other,
          colorKey: "NO_ANSWER",
          crmFilter: "ALL",
        },
      ]
    ),
    stage(
      "OWNER",
      "Spoke with the owner",
      "Real conversation with the decision maker.",
      ownerLeads,
      answeredLeads,
      CALL_STATUS_DEFS.CONNECTED.hex,
      [
        {
          key: "gk",
          label: "Stopped at gatekeeper",
          count: gatekeeperOnly,
          colorKey: "GATEKEEPER_BLOCKED",
          crmFilter: "GATEKEEPER",
        },
      ]
    ),
    stage(
      "MEETING",
      "Meeting booked",
      "Owner agreed to a demo or meeting.",
      meetingLeads,
      ownerLeads,
      CALL_STATUS_DEFS.MEETING_BOOKED.hex,
      [
        {
          key: "ni",
          label: "Not interested",
          count: ownerDeclined,
          colorKey: "NOT_INTERESTED",
          crmFilter: "NOT_INTERESTED",
        },
        {
          key: "open",
          label: "Open, follow-up set",
          count: ownerOpenWithNext,
          colorKey: "CONNECTED",
          crmFilter: "FOLLOW_UP",
        },
        {
          key: "leak",
          label: "Open, NO next step",
          count: ownerOpenNoNext,
          colorKey: "CONNECTED",
          crmFilter: "CONNECTED",
        },
      ]
    ),
  ];

  // ---- dial level ---------------------------------------------------------
  const outcomeCounts = emptyOutcomeCounts();
  for (const e of scopedEvents) outcomeCounts[e.outcome]++;
  const dialsTotal = (Object.values(outcomeCounts) as number[]).reduce((sum, n) => sum + n, 0);
  const human =
    outcomeCounts.GATEKEEPER_BLOCKED +
    outcomeCounts.CONNECTED +
    outcomeCounts.EMAIL_REQUESTED +
    outcomeCounts.NOT_INTERESTED +
    outcomeCounts.MEETING_BOOKED;
  const ownerConv =
    outcomeCounts.CONNECTED +
    outcomeCounts.EMAIL_REQUESTED +
    outcomeCounts.NOT_INTERESTED +
    outcomeCounts.MEETING_BOOKED;
  const historicalMeetingEvents = outcomeCounts.MEETING_BOOKED;
  // Report active CRM booked meetings (`meetingLeads`) as primary `meetings` metric so it
  // matches CRM and Kanban 100%, while exposing `historicalMeetingEvents` separately.
  const meetings = meetingLeads;

  // ---- current status snapshot (same function the CRM uses) ---------------
  const statusCounts = Object.fromEntries(
    (Object.keys(CALL_STATUS_DEFS) as CallStatusKey[]).map((k) => [k, 0])
  ) as Record<CallStatusKey, number>;
  let fuScheduled = 0;
  let fuOverdue = 0;
  let ownerNoNext = 0;
  const zoneMap = new Map<UsTimezoneGroup["id"], ZoneLeadCount>();
  let missingState = 0;
  for (const l of poolLeads) {
    const d = deriveCallStatus(l);
    statusCounts[d.key]++;
    const fu = extractFollowUp(l.notes);
    if (fu && d.key !== "NOT_INTERESTED") {
      fuScheduled++;
      if (isFollowUpOverdue(fu, nowMs)) fuOverdue++;
    }
    if (d.key === "CONNECTED" && !fu) ownerNoNext++;

    const zone = zoneForState(l.state);
    if (!zone) {
      missingState++;
    } else {
      const z = zoneMap.get(zone.groupId) ?? {
        groupId: zone.groupId,
        total: 0,
        untouched: 0,
        retry: 0,
      };
      z.total++;
      if (d.key === "UNTOUCHED") z.untouched++;
      if (d.key === "NO_ANSWER" || d.key === "CALL_COMPLETED" || d.key === "GATEKEEPER_BLOCKED") z.retry++;
      zoneMap.set(zone.groupId, z);
    }
  }

  // ---- attempt ladder -----------------------------------------------------
  const ladder = [1, 2, 3, 4].map((n) => ({
    attempt: n === 4 ? "4th+" : n === 1 ? "1st" : n === 2 ? "2nd" : "3rd",
    dials: 0,
    human: 0,
    owner: 0,
    rate: 0,
  }));
  {
    const seen = new Map<string, number>();
    const allByLead = events
      .filter((e) => poolIds.has(e.companyId))
      .sort((a, b) => a.atMs - b.atMs);
    for (const e of allByLead) {
      const n = (seen.get(e.companyId) ?? 0) + 1;
      seen.set(e.companyId, n);
      if (!inRange(e)) continue;
      const row = ladder[Math.min(n, 4) - 1]!;
      row.dials++;
      const d = CALL_STATUS_DEFS[e.outcome].depth;
      if (d >= 2) row.human++;
      if (d >= 3) row.owner++;
    }
    for (const r of ladder) r.rate = pct(r.human, r.dials);
  }

  // ---- 14 day daily series (PKT days, ignores the timeframe selector) -----
  const dailyMap = new Map<string, DailyPoint>();
  for (let i = 13; i >= 0; i--) {
    const ms = nowMs - i * 86400000;
    const key = zonedDayKey(ms, CALLER_TIMEZONE);
    dailyMap.set(key, {
      dayKey: key,
      dayLabel: zonedDayLabel(ms, CALLER_TIMEZONE),
      dials: 0,
      human: 0,
      owner: 0,
      meetings: 0,
    });
  }
  for (const e of events) {
    if (!poolIds.has(e.companyId)) continue;
    const p = dailyMap.get(zonedDayKey(e.atMs, CALLER_TIMEZONE));
    if (!p) continue;
    const d = CALL_STATUS_DEFS[e.outcome].depth;
    p.dials++;
    if (d >= 2) p.human++;
    if (d >= 3) p.owner++;
    if (d >= 4) p.meetings++;
  }

  // ---- timing (audit events only: exact timestamps) -----------------------
  const blankHours = (): HourStat[] =>
    Array.from({ length: 24 }, (_, hour) => ({
      hour,
      dials: 0,
      human: 0,
      owner: 0,
      meetings: 0,
      rate: 0,
    }));
  const prospectHours = blankHours();
  const callerHours = blankHours();
  let prospectDials = 0;
  let unknownZoneDials = 0;
  let timedHuman = 0;
  for (const e of scopedEvents) {
    if (e.source !== "audit") continue;
    const d = CALL_STATUS_DEFS[e.outcome].depth;
    const ch = callerHours[wallClock(e.atMs, CALLER_TIMEZONE).hour]!;
    ch.dials++;
    if (d >= 2) ch.human++;
    if (d >= 3) ch.owner++;
    if (d >= 4) ch.meetings++;

    const zone = zoneForState(leadById.get(e.companyId)?.state);
    if (!zone) {
      unknownZoneDials++;
      continue;
    }
    prospectDials++;
    if (d >= 2) timedHuman++;
    const ph = prospectHours[wallClock(e.atMs, zone.iana).hour]!;
    ph.dials++;
    if (d >= 2) ph.human++;
    if (d >= 3) ph.owner++;
    if (d >= 4) ph.meetings++;
  }
  for (const h of prospectHours) h.rate = pct(h.human, h.dials);
  for (const h of callerHours) h.rate = pct(h.human, h.dials);
  const overallTimedRate = pct(timedHuman, prospectDials);
  const { best, worst } = windowFromHours(prospectHours, overallTimedRate);
  const confidence: FunnelResult["timing"]["confidence"] =
    prospectDials === 0 ? "NONE" : prospectDials < 40 ? "LOW" : prospectDials < 150 ? "MEDIUM" : "HIGH";

  // ---- caller leaderboard (attribution by who made the call) --------------
  const callerRows = new Map<string, CallerRow>();
  for (const m of members) {
    callerRows.set(m.id, {
      id: m.id,
      name: m.name,
      title: m.title || "Sales Caller",
      assignedLeads: 0,
      untouchedLeft: 0,
      overdueFollowUps: 0,
      dials: 0,
      human: 0,
      owner: 0,
      meetings: 0,
      activeMeetings: 0,
      noAnswer: 0,
      gatekeeper: 0,
      notInterested: 0,
      pickRate: 0,
      ownerRate: 0,
      closeRate: 0,
      lastCallMs: null,
    });
  }
  for (const l of allLeads) {
    if (!l.assignedMemberId) continue;
    const row = callerRows.get(l.assignedMemberId);
    if (!row) continue;
    row.assignedLeads++;
    const d = deriveCallStatus(l);
    if (d.key === "UNTOUCHED") row.untouchedLeft++;
    if (d.key === "MEETING_BOOKED") row.activeMeetings++;
    const fu = extractFollowUp(l.notes);
    if (fu && d.key !== "NOT_INTERESTED" && isFollowUpOverdue(fu, nowMs)) row.overdueFollowUps++;
  }
  for (const e of events) {
    if (!inRange(e)) continue;
    if (!e.memberId) continue;
    const row = callerRows.get(e.memberId);
    if (!row) continue;
    const lead = leadById.get(e.companyId);
    if (row.assignedLeads > 0 && lead && lead.assignedMemberId !== e.memberId) {
      continue;
    }
    const d = CALL_STATUS_DEFS[e.outcome].depth;
    row.dials++;
    if (d >= 2) row.human++;
    if (d >= 3) row.owner++;
    if (d >= 4) row.meetings++;
    if (e.outcome === "NO_ANSWER") row.noAnswer++;
    if (e.outcome === "GATEKEEPER_BLOCKED") row.gatekeeper++;
    if (e.outcome === "NOT_INTERESTED") row.notInterested++;
    row.lastCallMs = Math.max(row.lastCallMs ?? 0, e.atMs);
  }
  for (const r of callerRows.values()) {
    r.pickRate = pct(r.human, r.dials);
    r.ownerRate = pct(r.owner, r.dials);
    r.closeRate = pct(r.meetings, r.owner);
  }

  // ---- ICP tiers (lead level) --------------------------------------------
  const tiers: TierRow[] = [
    { id: "A", label: "Tier A", range: "ICP 80-100", leads: 0, dialed: 0, answered: 0, owner: 0, meetings: 0, answerRate: 0, meetingRate: 0 },
    { id: "B", label: "Tier B", range: "ICP 50-79", leads: 0, dialed: 0, answered: 0, owner: 0, meetings: 0, answerRate: 0, meetingRate: 0 },
    { id: "C", label: "Tier C", range: "ICP below 50", leads: 0, dialed: 0, answered: 0, owner: 0, meetings: 0, answerRate: 0, meetingRate: 0 },
  ];
  for (const l of poolLeads) {
    const score = l.icpScore ?? 0;
    const t = tiers[score >= 80 ? 0 : score >= 50 ? 1 : 2]!;
    t.leads++;
    const depth = perLead.get(l.id)?.depth ?? 0;
    if (depth >= 1) t.dialed++;
    if (depth >= 2) t.answered++;
    if (depth >= 3) t.owner++;
    if (depth >= 4) t.meetings++;
  }
  for (const t of tiers) {
    t.answerRate = pct(t.answered, t.dialed);
    t.meetingRate = pct(t.meetings, t.dialed);
  }

  const attemptsSum = [...perLead.values()].reduce((s, x) => s + x.attempts, 0);

  let attendedMeetingsCount = 0;
  let noShowMeetingsCount = 0;
  let scheduledPendingCount = 0;
  let cancelledMeetingsCount = 0;
  const structuredByCompany = new Set<string>();

  for (const m of structuredMeetings) {
    if (!poolIds.has(m.companyId)) continue;
    structuredByCompany.add(m.companyId);
    if (m.status === "COMPLETED") attendedMeetingsCount++;
    else if (m.status === "NO_SHOW") noShowMeetingsCount++;
    else if (m.status === "CANCELLED") cancelledMeetingsCount++;
    else if (m.status === "SCHEDULED" || m.status === "RESCHEDULED") scheduledPendingCount++;
  }

  for (const l of poolLeads) {
    if (structuredByCompany.has(l.id)) continue;
    const n = l.notes || "";
    const hasAttended = /\(Meeting Attended\)/i.test(n);
    const hasNoShow =
      /\(Meeting No-Show\)|\bdont come in meeting\b|\bdidn['']t show\b|\bno[- ]show\b/i.test(n);
    if (hasAttended) attendedMeetingsCount++;
    if (hasNoShow) noShowMeetingsCount++;
    if (!hasAttended && !hasNoShow && deriveCallStatus(l).key === "MEETING_BOOKED") {
      scheduledPendingCount++;
    }
  }
  const completedMeetings = attendedMeetingsCount + noShowMeetingsCount;
  // Never fabricate 100% when 0 meetings have attendance marked yet
  const meetingShowRate: number | null =
    completedMeetings > 0
      ? Math.round((attendedMeetingsCount / completedMeetings) * 100)
      : null;

  // Phase 6: Commercial deal stage aggregation
  const dealStageCounts: Record<DealStage, number> = {
    NONE: 0,
    MEETING_BOOKED: 0,
    DISCOVERY: 0,
    PROPOSAL: 0,
    NEGOTIATION: 0,
    CLOSED_WON: 0,
    CLOSED_LOST: 0,
  };
  let activeDealCount = 0;
  let totalDealValueUsd = 0;

  for (const l of poolLeads) {
    const stage = (l.dealStage as DealStage) || "NONE";
    if (stage in dealStageCounts) {
      dealStageCounts[stage]++;
    }
    if (
      stage === "MEETING_BOOKED" ||
      stage === "DISCOVERY" ||
      stage === "PROPOSAL" ||
      stage === "NEGOTIATION"
    ) {
      activeDealCount++;
      if (typeof l.dealValueUsd === "number") {
        totalDealValueUsd += l.dealValueUsd;
      }
    }
  }

  return {
    pool,
    totalPool: totalLifetimePool,
    stages,
    outcomeCounts,
    statusCounts,
    dealStageCounts,
    activeDealCount,
    totalDealValueUsd,
    dial: {
      total: dialsTotal,
      human,
      owner: ownerConv,
      meetings,
      historicalMeetingEvents,
      pickRate: pct(human, dialsTotal),
      ownerRate: pct(ownerConv, dialsTotal),
      closeRate: pct(meetings, ownerLeads),
      dialsPerOwner: ownerConv > 0 ? Math.round(dialsTotal / ownerConv) : 0,
      dialsPerMeeting: meetings > 0 ? Math.round(dialsTotal / meetings) : 0,
      avgAttempts: dialedLeads > 0 ? Math.round((attemptsSum / dialedLeads) * 10) / 10 : 0,
      dialedLeads,
      meetingShowRate,
      meetingsAttended: attendedMeetingsCount,
      meetingsNoShow: noShowMeetingsCount,
      meetingsScheduledPending: scheduledPendingCount,
      meetingsCancelled: cancelledMeetingsCount,
    },
    followUps: { scheduled: fuScheduled, overdue: fuOverdue, ownerNoNextStep: ownerNoNext },
    attemptLadder: ladder,
    daily: [...dailyMap.values()],
    timing: {
      prospectHours,
      callerHours,
      prospectDials,
      unknownZoneDials,
      golden: best,
      weakest: worst,
      confidence,
      zoneLeads: US_TZ_GROUPS.map(
        (g) => zoneMap.get(g.id) ?? { groupId: g.id, total: 0, untouched: 0, retry: 0 }
      ),
      overallRate: overallTimedRate,
    },
    callers: [...callerRows.values()],
    tiers,
    quality: {
      auditCalls: events.filter((e) => e.source === "audit" && poolIds.has(e.companyId)).length,
      legacyNoteCalls: events.filter((e) => e.source === "note" && poolIds.has(e.companyId)).length,
      leadsMissingState: missingState,
    },
  };
}

/**
 * Computes strictly isolated, 100% CRM-verified Email Marketing analytics
 * (Product Marketing outreach) without mixing any cold-calling numbers.
 */
export function computeEmailFunnel(
  allLeads: FunnelLead[],
  events: CallEvent[],
  members: FunnelMember[],
  filters: FunnelFilters,
  structuredMeetings: FunnelMeetingInput[] = []
): EmailFunnelResult {
  const { scope, timeframe, nowMs, customDays } = filters;
  const range = timeframeRange(timeframe, nowMs, customDays);

  const scopedAllLeads = allLeads.filter((l) => {
    if (scope === "ALL") return true;
    if (scope === "UNASSIGNED") return !l.assignedMemberId;
    return l.assignedMemberId === scope;
  });
  const totalPool = scopedAllLeads.length;
  const scopedAllIds = new Set(scopedAllLeads.map((l) => l.id));
  const inRange = (e: CallEvent) => !range || (e.atMs >= range.from && e.atMs < range.to);
  const scopedEvents = events.filter((e) => scopedAllIds.has(e.companyId) && inRange(e));
  const touchedInPeriod = new Set(scopedEvents.map((e) => e.companyId));

  const poolLeads = scopedAllLeads.filter((l) => {
    if (timeframe === "ALL" || !range) return true;
    const created = l.createdAtMs ? l.createdAtMs >= range.from && l.createdAtMs < range.to : false;
    const updated = l.updatedAtMs ? l.updatedAtMs >= range.from && l.updatedAtMs < range.to : false;
    return created || updated || touchedInPeriod.has(l.id);
  });
  const pool = poolLeads.length;
  const poolIds = new Set(poolLeads.map((l) => l.id));

  const stageCounts: Record<EmailStageKey, number> = {
    NEW: 0,
    EMAILED: 0,
    NO_REPLY: 0,
    REPLIED: 0,
    INTERESTED: 0,
    DEMO_BOOKED: 0,
    NOT_INTERESTED: 0,
    BAD_EMAIL: 0,
  };

  let fuScheduled = 0;
  let fuOverdue = 0;
  for (const l of poolLeads) {
    const derived = deriveEmailStage(l);
    stageCounts[derived.key]++;
    const fu = extractFollowUp(l.notes);
    if (fu && derived.key !== "NOT_INTERESTED" && derived.key !== "BAD_EMAIL" && derived.key !== "DEMO_BOOKED") {
      fuScheduled++;
      if (isFollowUpOverdue(fu, nowMs)) fuOverdue++;
    }
  }

  const untouchedLeads = stageCounts.NEW;
  const emailedLeads = pool - untouchedLeads;
  const repliedLeads =
    stageCounts.REPLIED +
    stageCounts.INTERESTED +
    stageCounts.DEMO_BOOKED +
    stageCounts.NOT_INTERESTED;
  const interestedLeads = stageCounts.INTERESTED + stageCounts.DEMO_BOOKED;
  const activeDemosBooked = stageCounts.DEMO_BOOKED;
  const historicalDemoEvents = scopedEvents.filter((e) => e.outcome === "MEETING_BOOKED").length;

  const stages = [
    {
      id: "POOL",
      label: "Leads in Email CRM",
      description: "Verified prospects in Product Marketing outreach pool.",
      count: pool,
      pctOfPool: pool > 0 ? 100 : 0,
      stepPct: 100,
      hex: EMAIL_STAGE_DEFS.NEW.dot,
    },
    {
      id: "EMAILED",
      label: "Emailed (1st Touch+)",
      description: "Prospects who received at least one outreach email.",
      count: emailedLeads,
      pctOfPool: pct(emailedLeads, pool),
      stepPct: pct(emailedLeads, pool),
      hex: EMAIL_STAGE_DEFS.EMAILED.dot,
    },
    {
      id: "REPLIED",
      label: "Replied",
      description: "Prospects who replied (positive, questions, or declined).",
      count: repliedLeads,
      pctOfPool: pct(repliedLeads, pool),
      stepPct: pct(repliedLeads, emailedLeads),
      hex: EMAIL_STAGE_DEFS.REPLIED.dot,
    },
    {
      id: "INTERESTED",
      label: "Interested / Wants Info",
      description: "Asked for deck, pricing, walkthrough, or demo.",
      count: interestedLeads,
      pctOfPool: pct(interestedLeads, pool),
      stepPct: pct(interestedLeads, repliedLeads),
      hex: EMAIL_STAGE_DEFS.INTERESTED.dot,
    },
    {
      id: "DEMO_BOOKED",
      label: "Demo Booked (Active)",
      description: "Current scheduled demos in Email CRM.",
      count: activeDemosBooked,
      pctOfPool: pct(activeDemosBooked, pool),
      stepPct: pct(activeDemosBooked, interestedLeads),
      hex: EMAIL_STAGE_DEFS.DEMO_BOOKED.dot,
    },
  ];

  // Meetings tracking for Email Outreach
  let attended = 0;
  let noShow = 0;
  let scheduledPending = 0;
  let cancelled = 0;
  const seenCompany = new Set<string>();
  for (const m of structuredMeetings) {
    if (!poolIds.has(m.companyId)) continue;
    seenCompany.add(m.companyId);
    if (m.status === "COMPLETED") attended++;
    else if (m.status === "NO_SHOW") noShow++;
    else if (m.status === "CANCELLED") cancelled++;
    else if (m.status === "SCHEDULED" || m.status === "RESCHEDULED") scheduledPending++;
  }
  for (const l of poolLeads) {
    if (seenCompany.has(l.id)) continue;
    const n = l.notes || "";
    const hasAttended = /\(Meeting Attended\)/i.test(n);
    const hasNoShow = /\(Meeting No-Show\)|\bdont come in meeting\b|\bno[- ]show\b/i.test(n);
    if (hasAttended) attended++;
    if (hasNoShow) noShow++;
    if (!hasAttended && !hasNoShow && deriveEmailStage(l).key === "DEMO_BOOKED") scheduledPending++;
  }
  const showRate = attended + noShow > 0 ? Math.round((attended / (attended + noShow)) * 100) : null;

  // Rep leaderboard
  const repMap = new Map<string, EmailRepRow>();
  for (const m of members) {
    repMap.set(m.id, {
      id: m.id,
      name: m.name,
      title: m.title || "Email Marketer",
      assignedLeads: 0,
      untouchedLeft: 0,
      emailedLeads: 0,
      repliedLeads: 0,
      interestedLeads: 0,
      overdueFollowUps: 0,
      emailsLogged: 0,
      activeDemosBooked: 0,
      replyRate: 0,
    });
  }
  for (const l of scopedAllLeads) {
    if (!l.assignedMemberId) continue;
    const row = repMap.get(l.assignedMemberId);
    if (!row) continue;
    row.assignedLeads++;
    const d = deriveEmailStage(l);
    if (d.key === "NEW") row.untouchedLeft++;
    else row.emailedLeads++;
    if (d.key === "REPLIED" || d.key === "INTERESTED" || d.key === "DEMO_BOOKED" || d.key === "NOT_INTERESTED") {
      row.repliedLeads++;
    }
    if (d.key === "INTERESTED" || d.key === "DEMO_BOOKED") {
      row.interestedLeads++;
    }
    if (d.key === "DEMO_BOOKED") row.activeDemosBooked++;
    const fu = extractFollowUp(l.notes);
    if (fu && d.key !== "NOT_INTERESTED" && d.key !== "BAD_EMAIL" && d.key !== "DEMO_BOOKED" && isFollowUpOverdue(fu, nowMs)) {
      row.overdueFollowUps++;
    }
  }
  for (const e of scopedEvents) {
    if (!e.memberId) continue;
    const row = repMap.get(e.memberId);
    if (row) row.emailsLogged++;
  }
  for (const r of repMap.values()) {
    r.replyRate = pct(r.repliedLeads, r.emailedLeads);
  }

  // Daily 14-day Email Activity
  const dailyMap = new Map<string, { dayKey: string; dayLabel: string; logged: number; replied: number; demos: number }>();
  for (let i = 13; i >= 0; i--) {
    const ms = nowMs - i * 86400000;
    const key = zonedDayKey(ms, CALLER_TIMEZONE);
    dailyMap.set(key, { dayKey: key, dayLabel: zonedDayLabel(ms, CALLER_TIMEZONE), logged: 0, replied: 0, demos: 0 });
  }
  for (const e of events) {
    if (!poolIds.has(e.companyId)) continue;
    const p = dailyMap.get(zonedDayKey(e.atMs, CALLER_TIMEZONE));
    if (!p) continue;
    p.logged++;
    const depth = CALL_STATUS_DEFS[e.outcome].depth;
    if (depth >= 2) p.replied++;
    if (depth >= 4) p.demos++;
  }

  const dealStageCounts: Record<DealStage, number> = {
    NONE: 0,
    MEETING_BOOKED: 0,
    DISCOVERY: 0,
    PROPOSAL: 0,
    NEGOTIATION: 0,
    CLOSED_WON: 0,
    CLOSED_LOST: 0,
  };
  let activeDealCount = 0;
  let totalDealValueUsd = 0;
  for (const l of poolLeads) {
    const stage = (l.dealStage as DealStage) || "NONE";
    if (stage in dealStageCounts) dealStageCounts[stage]++;
    if (stage === "MEETING_BOOKED" || stage === "DISCOVERY" || stage === "PROPOSAL" || stage === "NEGOTIATION") {
      activeDealCount++;
      if (typeof l.dealValueUsd === "number") totalDealValueUsd += l.dealValueUsd;
    }
  }

  return {
    pool,
    totalPool,
    stageCounts,
    stages,
    activity: {
      totalLogged: scopedEvents.length,
      emailedLeads,
      untouchedLeads,
      repliedLeads,
      interestedLeads,
      activeDemosBooked,
      historicalDemoEvents,
      bouncedLeads: stageCounts.BAD_EMAIL,
      declinedLeads: stageCounts.NOT_INTERESTED,
      replyRate: pct(repliedLeads, emailedLeads),
      interestRate: pct(interestedLeads, emailedLeads),
      demoRate: pct(activeDemosBooked, emailedLeads),
    },
    followUps: { scheduled: fuScheduled, overdue: fuOverdue },
    meetings: { activeBooked: activeDemosBooked, scheduledPending, attended, noShow, cancelled, showRate },
    reps: [...repMap.values()].filter((r) => r.assignedLeads > 0 || r.emailsLogged > 0),
    daily: [...dailyMap.values()],
    dealStageCounts,
    activeDealCount,
    totalDealValueUsd,
  };
}
