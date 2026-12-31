import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { auditLogs, companies, contacts, emailSequenceEnrollments, leadScores, systemSettings, type QualificationStatus, type DealStage } from "../db/schema";
import { POST_APPROVAL, type LifecycleStatus } from "../domain/lifecycle";
import { getContactsForCompanies, toContactInput } from "./contacts";
import { classifyEmail, classifyTitle, pickBestContact } from "../domain/contact";
import { cleanPhone, normalizeCompanyName, normalizeWebsite } from "../domain/normalize";
import { cleanPersonName } from "../enrichment/people";
import { evaluateGate, type LeadGate } from "../domain/gate";
import { type FactMap, factValue } from "../domain/facts";
import { type CustomCrmColumn } from "../domain/niche-fields";
import { setFact } from "./facts";
import { audit } from "./audit";
import { createNotification } from "./notifications";
import { createDncSuggestion } from "./dnc-suggestions";
import {
  CALL_STATUS_DEFS,
  extractFollowUp,
  inferOutcomeFromText,
  isSystemBattlecardOrTagLine,
  lifecycleStatusForOutcome,
  outcomeKeyFromEnum,
  parseCallLog,
  refineConnectedOutcome,
  detectDncLanguage,
  type CallOutcomeKey,
} from "../domain/call-outcomes";
import { CALLER_TIMEZONE, parseFollowUpMs } from "../domain/call-time";
import { computeAutoFollowUpCadence } from "../domain/focus-queue";
import {
  ensureAssignmentTask,
  reassignOpenActivities,
  syncNextActivityForCompany,
  syncActivityDueAt,
} from "./activities";

export function extractLatestFollowUp(notes: string | null | undefined): string | null {
  return extractFollowUp(notes);
}

export function stripFollowUpTags(notes: string | null | undefined): string {
  if (!notes) return "";
  return notes
    .replace(/\[(?:Next )?Follow-?up Scheduled:\s*([^\]]+)\]\s*/gi, "")
    .trim();
}

export function extractCallerNotes(rawNotes: string | null | undefined): string {
  if (!rawNotes) return "";
  const lines = rawNotes.split("\n");
  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    if (/^\[(?:Next )?Follow-?up Scheduled:\s*[^\]]+\]$/i.test(trimmed)) return true;
    return !isSystemBattlecardOrTagLine(trimmed);
  });
  return filtered.join("\n").trim();
}


export interface CallerLeadView {
  companyId: string;
  name: string;
  website: string | null;
  phone: string | null;
  address?: string | null;
  city: string | null;
  state: string | null;
  status: LifecycleStatus;
  icpScore: number;
  confidence: number;
  grade: string;
  bestContact: {
    name: string | null;
    title: string | null;
    phone: string | null;
    email: string | null;
    linkedinUrl?: string | null;
    grade: string;
  };
  replacement: string;
  installation: string;
  financing: string;
  software: string;
  facts: Record<string, string>;
  financingObserved?: boolean;
  installSignalObserved?: boolean;
  onlineBookingObserved?: boolean;
  researchSummary: string | null;
  painIdentified?: string | null;
  nextFollowUpAt?: Date | null;
  qualificationStatus?: QualificationStatus | null;
  dealStage?: DealStage | null;
  dealValueUsd?: number | null;
  notes: string | null;
  nextFollowUp: string | null;
  assignedMemberId: string | null;
  assignedMemberName: string | null;
  marketId?: string;
  marketName?: string;
  createdAt?: string | null;
  approvedAt?: string | null;
  updatedAt?: string | null;
  isHotBoosted?: boolean;
  emailOpens?: number;
  emailClicks?: number;
}

export function getDefaultCallNote(outcome: string): string {
  switch (outcome) {
    case "NO_ANSWER":
      return "No answer / Rang out";
    case "GATEKEEPER_BLOCKED":
      return "Gatekeeper blocked / Receptionist refused transfer";
    case "WRONG_NUMBER":
      return "Wrong number / Disconnected line";
    case "CALL_COMPLETED":
      return "Left voicemail / Follow-up required";
    case "CONNECTED":
      return "Connected / Spoke with contact";
    case "NOT_INTERESTED":
      return "Spoke with owner / Not interested";
    case "MEETING_BOOKED":
      return "Meeting booked";
    default:
      return "Call completed";
  }
}

export interface CallFeedbackInput {
  companyId: string;
  actor: string;
  callOutcome:
    | "CONNECTED"
    | "MEETING_BOOKED"
    | "GATEKEEPER_BLOCKED"
    | "WRONG_NUMBER"
    | "NO_ANSWER"
    | "CALL_COMPLETED"
    | "NOT_INTERESTED"
    | "EMAIL_REQUESTED";
  painIdentified?: string | null;
  softwareConfirmed?: string | null;
  fleetSizeConfirmed?: number | null;
  emailConfirmed?: string | null;
  callerNotes: string;
  followUpDate?: string | null;
  /** When true, explicitly clears any existing follow-up even on an unfulfilled callback retry. */
  clearFollowUp?: boolean | null;
  /**
   * Unique id generated in the browser for this submission. Makes retries safe: the server
   * saves a given clientLogId at most once.
   */
  clientLogId?: string | null;
  /** Phase 5: Flag lead for Do Not Call blocklist review */
  requestDnc?: boolean | null;
}

export async function getCallerQueue(
  db: Db,
  marketId?: string,
  _gate?: Partial<LeadGate> | null,
  options?: {
    includeCrossMarketForOwner?: boolean;
    marketNames?: Record<string, string>;
  }
): Promise<CallerLeadView[]> {
  const callerStatuses: LifecycleStatus[] = [...POST_APPROVAL];

  const statusCondition = inArray(companies.status, callerStatuses);

  const whereClause =
    marketId && !options?.includeCrossMarketForOwner
      ? and(statusCondition, eq(companies.marketId, marketId))
      : statusCondition;

  const rows = await db
    .select()
    .from(companies)
    .where(whereClause);

  if (rows.length === 0) return [];

  const companyIds = rows.map((r) => r.id);
  const [contactsMap, scoresRows, emailRows] = await Promise.all([
    getContactsForCompanies(db, companyIds),
    db
      .select()
      .from(leadScores)
      .where(inArray(leadScores.companyId, companyIds)),
    db
      .select({
        companyId: emailSequenceEnrollments.companyId,
        isHotBoosted: emailSequenceEnrollments.isHotBoosted,
        openCount: emailSequenceEnrollments.openCount,
        clickCount: emailSequenceEnrollments.clickCount,
      })
      .from(emailSequenceEnrollments)
      .where(inArray(emailSequenceEnrollments.companyId, companyIds)),
  ]);
  const scoreMap = new Map(scoresRows.map((s) => [s.companyId, s]));
  const emailWarmMap = new Map<string, { isHotBoosted: boolean; opens: number; clicks: number }>();
  for (const er of emailRows) {
    const prev = emailWarmMap.get(er.companyId);
    const opens = (prev?.opens ?? 0) + (er.openCount ?? 0);
    const clicks = (prev?.clicks ?? 0) + (er.clickCount ?? 0);
    const hot = Boolean(prev?.isHotBoosted || er.isHotBoosted || opens + clicks >= 2);
    emailWarmMap.set(er.companyId, { isHotBoosted: hot, opens, clicks });
  }

  const queue: CallerLeadView[] = [];

  for (const c of rows) {
    const cs = (contactsMap.get(c.id) ?? []).map(toContactInput);
    const best = pickBestContact(cs, c.phoneDisplay);

    const score = scoreMap.get(c.id);
    const facts = (c.facts as FactMap) || {};
    const flatFacts: Record<string, string> = {};
    for (const [k, v] of Object.entries(facts)) {
      if (v && typeof v === "object" && "value" in v && typeof (v as any).value === "string") {
        flatFacts[k] = (v as any).value;
      } else if (typeof v === "string") {
        flatFacts[k] = v;
      }
    }

    const effectiveStatus: LifecycleStatus = callerStatuses.includes(c.status as LifecycleStatus)
      ? (c.status as LifecycleStatus)
      : "APPROVED";

    queue.push({
      companyId: c.id,
      name: c.name,
      website: c.website,
      phone: c.phoneDisplay,
      address: c.address ?? null,
      city: c.city,
      state: c.state,
      status: effectiveStatus,
      icpScore: score?.icpScore || 0,
      confidence: score?.researchConfidence || 0,
      grade: score?.grade || best.grade,
      bestContact: {
        name: best.name,
        title: best.title,
        phone: best.phone,
        email: best.email,
        linkedinUrl: best.linkedinUrl || flatFacts["linkedin"] || flatFacts["linkedin_url"] || null,
        grade: best.grade,
      },
      replacement: factValue(facts, "replacement"),
      installation: factValue(facts, "installation"),
      financing: factValue(facts, "financing"),
      software: factValue(facts, "software"),
      facts: flatFacts,
      financingObserved: factValue(facts, "financing") === "YES",
      installSignalObserved:
        factValue(facts, "installation") === "YES" || factValue(facts, "replacement") === "YES",
      onlineBookingObserved: flatFacts["onlineBooking"] === "YES",
      researchSummary: c.researchSummary,
      notes: c.notes,
      painIdentified: c.painIdentified,
      qualificationStatus: (c.qualificationStatus as QualificationStatus) || "UNQUALIFIED",
      dealStage: (c.dealStage as DealStage) || "NONE",
      dealValueUsd: c.dealValueUsd ?? null,
      nextFollowUp: extractLatestFollowUp(c.notes),
      nextFollowUpAt: c.nextFollowUpAt,
      assignedMemberId: c.assignedMemberId ?? null,
      assignedMemberName: c.assignedMemberName ?? null,
      marketId: c.marketId,
      marketName: options?.marketNames?.[c.marketId] || undefined,
      createdAt: c.createdAt ? (c.createdAt instanceof Date ? c.createdAt.toISOString() : String(c.createdAt)) : null,
      approvedAt: c.approvedAt ? (c.approvedAt instanceof Date ? c.approvedAt.toISOString() : String(c.approvedAt)) : null,
      updatedAt: c.updatedAt ? (c.updatedAt instanceof Date ? c.updatedAt.toISOString() : String(c.updatedAt)) : null,
      isHotBoosted: emailWarmMap.get(c.id)?.isHotBoosted ?? false,
      emailOpens: emailWarmMap.get(c.id)?.opens ?? 0,
      emailClicks: emailWarmMap.get(c.id)?.clicks ?? 0,
    });
  }

  // Sort queue: active market leads first, then by date (today first, then yesterday, etc.), then by highest ICP Score
  queue.sort((a, b) => {
    if (marketId) {
      const aMatch = a.marketId === marketId ? 1 : 0;
      const bMatch = b.marketId === marketId ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }
    const aTime = a.approvedAt ? new Date(a.approvedAt).getTime() : a.createdAt ? new Date(a.createdAt).getTime() : a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const bTime = b.approvedAt ? new Date(b.approvedAt).getTime() : b.createdAt ? new Date(b.createdAt).getTime() : b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    const aDay = aTime ? new Date(aTime).toISOString().slice(0, 10) : "";
    const bDay = bTime ? new Date(bTime).toISOString().slice(0, 10) : "";
    if (aDay !== bDay) {
      return bTime - aTime;
    }
    return b.icpScore - a.icpScore;
  });
  return queue;
}

/**
 * Runs `fn` inside one DB transaction. Every function that reads a lead's notes and writes
 * them back (log call, follow-up, reset ...) goes through this so two simultaneous writers
 * (two tabs, a retry, an owner edit) can never overwrite each other's log lines.
 */
async function inLeadTransaction<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => fn(tx as unknown as Db));
}

const SYSTEM_NOTE_PREFIXES = [
  "BATTLECARD:",
  "15-SECOND OPENING SCRIPT:",
  "Focus:",
  "Local Market:",
  "Gatekeeper Strategy:",
  "Reputation:",
  "Authority:",
  "PITCH ANGLE:",
];

function isSystemNoteLine(line: string): boolean {
  if (/^\[(?:Next )?Follow-?up Scheduled:\s*[^\]]+\]$/i.test(line)) return false;
  if (/\((?:Ready to Call|Number Corrected|Outcome Reset)\)\]/i.test(line)) return false;
  return isSystemBattlecardOrTagLine(line);
}

/** Splits stored notes into the follow-up tag, human call-log lines and research/system lines. */
export function splitNotes(notes: string | null | undefined): {
  followUp: string | null;
  logLines: string[];
  systemLines: string[];
} {
  const followUp = extractLatestFollowUp(notes);
  const lines = stripFollowUpTags(notes)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    followUp,
    logLines: lines.filter((l) => !isSystemNoteLine(l)),
    systemLines: lines.filter(isSystemNoteLine),
  };
}

/** Rebuilds notes without losing any line: [follow-up tag], newest logs first, research lines last. */
export function composeNotes(parts: {
  followUp: string | null;
  logLines: string[];
  systemLines: string[];
}): string | null {
  const body = [...parts.logLines, ...parts.systemLines].join("\n");
  if (parts.followUp) {
    return body
      ? `[Next Follow-up Scheduled: ${parts.followUp}]\n${body}`
      : `[Next Follow-up Scheduled: ${parts.followUp}]`;
  }
  return body || null;
}

/** Adds a new call-log line on top of existing notes while preserving every other line. */
export function prependLogEntry(
  notes: string | null | undefined,
  entry: string,
  followUp: string | null
): string {
  const split = splitNotes(notes);
  return (
    composeNotes({
      followUp,
      logLines: [entry, ...split.logLines],
      systemLines: split.systemLines,
    }) || entry
  );
}

/** Lifecycle statuses that already mean "meeting booked or beyond"; a later retry must not demote them. */
const PROTECTED_PROGRESS_STATUSES = new Set([
  "MEETING_BOOKED",
  "QUALIFIED",
  "DISCOVERY",
  "PROPOSAL",
  "PILOT",
  "CLOSED",
]);

/** Outcomes where the callback was NOT fulfilled, so an existing follow-up must stay alive. */
const UNFULFILLED_CALLBACK_OUTCOMES = new Set<CallOutcomeKey>([
  "NO_ANSWER",
  "CALL_COMPLETED",
  "GATEKEEPER_BLOCKED",
]);

export interface CallFeedbackResult {
  ok: true;
  nextStatus: LifecycleStatus;
  updatedNotes: string;
  nextFollowUp: string | null;
  updatedAt: string;
  /** True when this exact submission (clientLogId) was already saved, so nothing was written twice. */
  duplicate?: boolean;
  /** Set when the system re-scheduled an existing callback because the caller did not reach anyone. */
  autoRescheduleReason?: string | null;
  /** Phase 5: Whether a DNC blocklist suggestion was automatically created or updated */
  dncSuggested?: boolean;
}

export async function recordCallFeedback(
  db: Db,
  input: CallFeedbackInput
): Promise<CallFeedbackResult> {
  return inLeadTransaction(db, (tx) => recordCallFeedbackInTransaction(tx, input));
}

async function recordCallFeedbackInTransaction(
  db: Db,
  input: CallFeedbackInput
): Promise<CallFeedbackResult> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .limit(1)
    .for("update");

  if (!company) throw new Error(`Company ${input.companyId} not found`);

  // Idempotency: a retried submission (flaky internet, double click) must never log twice.
  if (input.clientLogId) {
    const [already] = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "caller.call_logged"),
          eq(auditLogs.entityId, input.companyId),
          sql`${auditLogs.details}->>'clientLogId' = ${input.clientLogId}`
        )
      )
      .limit(1);
    if (already) {
      return {
        ok: true,
        duplicate: true,
        nextStatus: company.status as LifecycleStatus,
        updatedNotes: company.notes ?? "",
        nextFollowUp: extractLatestFollowUp(company.notes),
        updatedAt: new Date().toISOString(),
      };
    }
  }

  const cleanUserNote = stripFollowUpTags(input.callerNotes).trim();

  // The caller's button is authoritative. Only the generic "Connected" may be refined, and only by
  // an unambiguous note (meeting booked, voicemail, hard refusal...). See refineConnectedOutcome.
  const refinedOutcome =
    input.callOutcome === "CONNECTED" ? refineConnectedOutcome(cleanUserNote) : null;
  const effectiveOutcome: CallOutcomeKey = refinedOutcome ?? input.callOutcome;

  const isTerminalOutcome =
    effectiveOutcome === "MEETING_BOOKED" ||
    effectiveOutcome === "NOT_INTERESTED" ||
    effectiveOutcome === "WRONG_NUMBER";

  let nextStatus: LifecycleStatus = lifecycleStatusForOutcome(effectiveOutcome);
  if (
    !isTerminalOutcome &&
    input.painIdentified &&
    input.painIdentified.trim().length > 0
  ) {
    nextStatus = "PAIN_FOUND";
  }
  // A lead that already has a meeting must not be demoted by a later "no answer" / voicemail retry.
  // But if the caller actually connected and chose a new outcome (or marked not interested), respect the decision!
  if (
    PROTECTED_PROGRESS_STATUSES.has(company.status) &&
    UNFULFILLED_CALLBACK_OUTCOMES.has(effectiveOutcome)
  ) {
    nextStatus = company.status as LifecycleStatus;
  }

  // 1. If human confirmed software, record with HUMAN_CONFIRMED provenance
  if (input.softwareConfirmed && input.softwareConfirmed !== "UNKNOWN") {
    await setFact(db, {
      companyId: input.companyId,
      field: "software",
      value: input.softwareConfirmed.trim().toLowerCase(),
      confidence: 1.0,
      provenance: "HUMAN_CONFIRMED",
      sourceType: "manual_entry",
      evidenceText: `Confirmed by ${input.actor} during phone discovery call: "${input.softwareConfirmed}"`,
      actor: input.actor,
    });
  }

  // 2. If human confirmed fleet size / employee count, record fact
  if (input.fleetSizeConfirmed && input.fleetSizeConfirmed > 0) {
    await setFact(db, {
      companyId: input.companyId,
      field: "employees",
      value: String(input.fleetSizeConfirmed),
      confidence: 1.0,
      provenance: "HUMAN_CONFIRMED",
      sourceType: "manual_entry",
      evidenceText: `Confirmed by ${input.actor} during phone discovery call: ${input.fleetSizeConfirmed} active technicians/trucks`,
      actor: input.actor,
    });
  }

  // 3. If human captured / confirmed an email during call, persist to contacts and company facts
  if (input.emailConfirmed && input.emailConfirmed.trim()) {
    const cleanEmail = input.emailConfirmed.trim().toLowerCase();
    const existingContacts = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.companyId, input.companyId), eq(contacts.status, "ACTIVE")));

    if (existingContacts.length > 0) {
      await db
        .update(contacts)
        .set({
          email: cleanEmail,
          emailType: classifyEmail(cleanEmail, company.domain),
          verified: true,
          updatedAt: new Date(),
        })
        .where(eq(contacts.id, existingContacts[0]!.id));
    } else {
      await db.insert(contacts).values({
        companyId: input.companyId,
        name: "Decision Maker",
        email: cleanEmail,
        emailType: classifyEmail(cleanEmail, company.domain),
        verified: true,
      });
    }
  }

  // 3. Follow-up rules
  //    - Terminal outcome: all callbacks are cleared.
  //    - Caller picked a date: that date is saved.
  //    - Caller reached nobody (no answer / voicemail / gatekeeper) but the lead had a callback:
  //      the callback is NOT lost, it is re-scheduled on the prospect's business hours.
  //    - Caller actually spoke to someone and picked no new date: the old callback was fulfilled.
  const followUpMatch = (input.callerNotes || "").match(/\[Next Follow-up Scheduled:\s*([^\]]+)\]/i);
  const extractedFollowUp = followUpMatch ? followUpMatch[1]?.trim() : null;
  const explicitFollowUp =
    (input.followUpDate ? input.followUpDate.trim() : null) || extractedFollowUp;

  const previousFollowUp = extractLatestFollowUp(company.notes);
  const previousAttempts = parseCallLog(company.notes).length;

  let effectiveFollowUp: string | null =
    !isTerminalOutcome && explicitFollowUp && explicitFollowUp.length > 0
      ? explicitFollowUp
      : null;
  let autoRescheduleReason: string | null = null;

  if (
    !effectiveFollowUp &&
    !isTerminalOutcome &&
    !input.clearFollowUp &&
    previousFollowUp &&
    UNFULFILLED_CALLBACK_OUTCOMES.has(effectiveOutcome)
  ) {
    const cadence = computeAutoFollowUpCadence({
      outcome: effectiveOutcome,
      previousAttempts,
      state: company.state,
    });
    effectiveFollowUp = cadence.nextFollowUpIso;
    autoRescheduleReason = cadence.cadenceReason;
  }

  let noteBody = cleanUserNote || getDefaultCallNote(effectiveOutcome);
  if (
    input.emailConfirmed &&
    input.emailConfirmed.trim() &&
    !noteBody.toLowerCase().includes(input.emailConfirmed.trim().toLowerCase())
  ) {
    noteBody = `${noteBody} • Email: ${input.emailConfirmed.trim()}`;
  }

  const timeStr = new Date().toLocaleString("en-US", {
    timeZone: CALLER_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  const outcomeLabel = CALL_STATUS_DEFS[effectiveOutcome]?.noteLabel || "Left Voicemail";

  const newCallLogEntry = `[${timeStr} • ${input.actor || "Caller"} (${outcomeLabel})]: ${noteBody}`;
  const finalNotes = prependLogEntry(company.notes, newCallLogEntry, effectiveFollowUp);

  const updatedAt = new Date();
  // Phase 1 dual-write: derive next_follow_up_at from effectiveFollowUp (PKT-naive → UTC Date)
  const followUpUtc = effectiveFollowUp
    ? (() => { const ms = parseFollowUpMs(effectiveFollowUp); return ms ? new Date(ms) : null; })()
    : null;
  await db
    .update(companies)      .set({
        status: nextStatus,
        notes: finalNotes,
        updatedAt,
        nextFollowUpAt: followUpUtc,
        // Only write painIdentified when the caller provided a non-empty value
        ...(input.painIdentified?.trim() ? { painIdentified: input.painIdentified.trim() } : {}),
        // Phase 6: auto-sync qualification_status and deal_stage from call outcome
        ...(effectiveOutcome === "NOT_INTERESTED"
          ? {
              qualificationStatus: "DISQUALIFIED" as QualificationStatus,
              ...(company.dealStage !== "NONE" ? { dealStage: "CLOSED_LOST" as DealStage } : {}),
            }
          : effectiveOutcome === "MEETING_BOOKED"
          ? {
              qualificationStatus: "QUALIFIED" as QualificationStatus,
              dealStage: "MEETING_BOOKED" as DealStage,
            }
          : company.dealStage === "MEETING_BOOKED"
          ? {
              dealStage: "NONE" as DealStage,
              dealValueUsd: null,
            }
          : (input.painIdentified?.trim() && company.qualificationStatus === "UNQUALIFIED")
          ? { qualificationStatus: "PAIN_IDENTIFIED" as QualificationStatus }
          : {}),
      })
    .where(eq(companies.id, input.companyId));

  // Phase 2: Complete previous open task and create next activity (CALL, EMAIL, MEETING_PREP, or SKIPPED)
  await syncNextActivityForCompany(db, {
    companyId: input.companyId,
    outcome: effectiveOutcome,
    nextStatus,
    followUpDate: followUpUtc,
    assignedMemberId: company.assignedMemberId,
    assignedMemberName: company.assignedMemberName,
    callerNotes: noteBody,
    actor: input.actor,
  });

  // Phase 5: DNC Automation & Blocklist Suggestion
  // Triggered when caller marks NOT_INTERESTED with DNC keywords, explicitly flags requestDnc,
  // or when DNC refusal language is detected in caller notes.
  const dncCheck = detectDncLanguage(cleanUserNote);
  const shouldSuggestDnc =
    Boolean(input.requestDnc) ||
    dncCheck.isDnc ||
    (effectiveOutcome === "NOT_INTERESTED" && dncCheck.isDnc);

  if (shouldSuggestDnc) {
    try {
      await createDncSuggestion(db, {
        companyId: company.id,
        companyName: company.name,
        phone: company.phoneDisplay || company.phoneE164 || null,
        domain: company.domain || null,
        callerNotes: noteBody,
        detectedKeyword: dncCheck.matchedKeyword || (input.requestDnc ? "caller_requested" : "not_interested"),
        suggestedBy: input.actor,
      });
    } catch (dncErr) {
      console.warn("Failed to create DNC suggestion:", dncErr);
    }
  }

  // Phase 2 Smart Router: auto-stop active email sequences on NOT_INTERESTED/DNC,
  // and auto-enroll NO_ANSWER leads into the niche's active email follow-up campaign if available.
  if (shouldSuggestDnc || effectiveOutcome === "NOT_INTERESTED") {
    import("./email-automation")
      .then(({ pauseLeadSequencesByCompanyOrEmail }) =>
        pauseLeadSequencesByCompanyOrEmail(db, {
          companyId: company.id,
          reason: "dnc",
          note: "Auto-stopped: Caller marked Not Interested / DNC",
          actor: input.actor,
        })
      )
      .catch(() => {});
  } else if (effectiveOutcome === "NO_ANSWER" && company.marketId) {
    import("./email-automation")
      .then(({ enrollSingleLeadIfNicheHasActiveCampaign }) =>
        enrollSingleLeadIfNicheHasActiveCampaign(db, {
          marketId: company.marketId,
          companyId: company.id,
          actor: input.actor,
        })
      )
      .catch(() => {});
  }

  // 4. Append audit log (this row is also the idempotency key and the durable call record)
  await audit(db, {
    actor: input.actor,
    action: "caller.call_logged",
    entityType: "company",
    entityId: input.companyId,
    companyId: input.companyId,
    details: {
      callOutcome: effectiveOutcome,
      selectedOutcome: input.callOutcome,
      nextStatus,
      previousStatus: company.status,
      attemptNumber: previousAttempts + 1,
      painIdentified: input.painIdentified,
      softwareConfirmed: input.softwareConfirmed,
      fleetSizeConfirmed: input.fleetSizeConfirmed,
      notes: noteBody,
      effectiveFollowUp,
      previousFollowUp,
      autoRescheduleReason,
      dncSuggested: shouldSuggestDnc,
      clientLogId: input.clientLogId ?? null,
    },
  });

  return {
    ok: true,
    nextStatus,
    updatedNotes: finalNotes,
    nextFollowUp: effectiveFollowUp,
    updatedAt: updatedAt.toISOString(),
    autoRescheduleReason,
    dncSuggested: shouldSuggestDnc,
  };
}

export interface UpdateLeadCrmInput {
  companyId: string;
  name?: string;
  website?: string | null;
  phone?: string | null;
  city?: string | null;
  state?: string | null;
  address?: string | null;
  status?: LifecycleStatus;
  contactName?: string | null;
  contactTitle?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  contactLinkedin?: string | null;
  nextFollowUp?: string | null;
  notes?: string | null;
  assignedMemberId?: string | null;
  assignedMemberName?: string | null;
  resetCallOutcome?: boolean;
}

function formatCallerTimeStr(): string {
  return new Date().toLocaleString("en-US", {
    timeZone: CALLER_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function outcomeToLifecycleStatus(outcome: CallOutcomeKey): LifecycleStatus {
  return lifecycleStatusForOutcome(outcome);
}

export async function updateLeadCrmDetails(
  db: Db,
  input: UpdateLeadCrmInput,
  actor: string
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus }> {
  return inLeadTransaction(db, (tx) => updateLeadCrmDetailsInTransaction(tx, input, actor));
}

export async function updateLeadStatusQuick(
  db: Db,
  companyId: string,
  status: LifecycleStatus,
  actor: string
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus }> {
  return inLeadTransaction(db, (tx) => updateLeadStatusQuickInTransaction(tx, companyId, status, actor));
}

export async function updateLeadFollowUp(
  db: Db,
  companyId: string,
  followUpDate: string | null,
  note: string | null | undefined,
  actor: string
): Promise<{ updatedNotes: string | null; nextFollowUp: string | null }> {
  return inLeadTransaction(db, (tx) =>
    updateLeadFollowUpInTransaction(tx, companyId, followUpDate, note, actor)
  );
}

export async function resetLeadCallStatus(
  db: Db,
  params: {
    companyId: string;
    newPhone?: string | null;
    clearFollowUp?: boolean;
    reason?: string | null;
    actor: string;
  }
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus; phoneDisplay: string | null }> {
  return inLeadTransaction(db, (tx) => resetLeadCallStatusInTransaction(tx, params));
}

export async function deleteCallLogEntry(
  db: Db,
  companyId: string,
  logIndex: number,
  actor: string
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus }> {
  return inLeadTransaction(db, (tx) => deleteCallLogEntryInTransaction(tx, companyId, logIndex, actor));
}

export async function updateLeadSmartField(
  db: Db,
  companyId: string,
  fieldKey: string,
  value: string,
  actor: string
): Promise<{ nextStatus: LifecycleStatus; updatedNotes: string | null }> {
  return inLeadTransaction(db, (tx) =>
    updateLeadSmartFieldInTransaction(tx, companyId, fieldKey, value, actor)
  );
}

function lifecycleStatusToOutcome(status: LifecycleStatus): CallOutcomeKey | null {
  switch (status) {
    case "MEETING_BOOKED":
    case "QUALIFIED":
    case "CLOSED":
      return "MEETING_BOOKED";
    case "CONNECTED":
    case "PAIN_FOUND":
      return "CONNECTED";
    case "LOST":
      return "NOT_INTERESTED";
    case "CALLING":
    case "NURTURE":
      return "NO_ANSWER";
    default:
      return null;
  }
}

async function updateLeadCrmDetailsInTransaction(
  db: Db,
  input: UpdateLeadCrmInput,
  actor: string
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus }> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .limit(1)
    .for("update");

  if (!company) throw new Error("Lead not found");

  const companyUpdates: Record<string, any> = {
    updatedAt: new Date(),
  };

  if (input.name !== undefined && input.name.trim()) {
    companyUpdates.name = input.name.trim();
    companyUpdates.nameKey = normalizeCompanyName(input.name.trim());
  }

  if (input.website !== undefined) {
    if (input.website && input.website.trim()) {
      const w = normalizeWebsite(input.website.trim());
      companyUpdates.website = w.ok ? w.value.url : input.website.trim();
      companyUpdates.domain = w.ok ? w.value.domain : null;
    } else {
      companyUpdates.website = null;
      companyUpdates.domain = null;
    }
  }

  if (input.phone !== undefined) {
    if (input.phone && input.phone.trim()) {
      const p = cleanPhone(input.phone.trim());
      companyUpdates.phoneDisplay = p ? p.display : input.phone.trim();
      companyUpdates.phoneE164 = p ? p.e164 : null;
    } else {
      companyUpdates.phoneDisplay = null;
      companyUpdates.phoneE164 = null;
    }
  }

  if (input.city !== undefined) {
    companyUpdates.city = input.city?.trim() || null;
    companyUpdates.cityKey = input.city?.trim().toLowerCase() || null;
  }

  if (input.state !== undefined) {
    companyUpdates.state = input.state?.trim().toUpperCase() || null;
  }

  if (input.address !== undefined) {
    companyUpdates.address = input.address?.trim() || null;
  }

  if (input.status !== undefined) {
    companyUpdates.status = input.status;
    if (input.status !== "MEETING_BOOKED") {
      companyUpdates.dealStage = "NONE";
      companyUpdates.dealValueUsd = null;
    } else {
      companyUpdates.dealStage = "MEETING_BOOKED";
    }
  }

  if (input.assignedMemberId !== undefined) {
    companyUpdates.assignedMemberId = input.assignedMemberId || null;
    companyUpdates.assignedMemberName = input.assignedMemberName || null;
  }

  let autoLoggedOutcome: CallOutcomeKey | null = null;
  let autoLoggedNoteText = "";

  // Handle notes + nextFollowUp cleanly, and auto-structure freeform caller notes
  if (input.notes !== undefined || input.nextFollowUp !== undefined) {
    const rawNotes = input.notes !== undefined ? (input.notes || "") : (company.notes || "");
    let cleanedNotes = stripFollowUpTags(rawNotes);
    const existingClean = stripFollowUpTags(company.notes);

    // If the caller added or edited a freeform inline note without a [timestamp • actor (outcome)] tag,
    // automatically structure the new note line so call logs, top KPI counters, and analytics stay in sync.
    // Clean note edits without corrupting freeform notes into pseudo call-log lines
    if (input.notes !== undefined && cleanedNotes && cleanedNotes !== existingClean) {
      cleanedNotes = cleanedNotes.trim();
    }

    const desiredFollowUp =
      input.nextFollowUp !== undefined
        ? input.nextFollowUp?.trim() || null
        : extractLatestFollowUp(company.notes);

    companyUpdates.notes = desiredFollowUp
      ? cleanedNotes
        ? `[Next Follow-up Scheduled: ${desiredFollowUp}]\n${cleanedNotes}`
        : `[Next Follow-up Scheduled: ${desiredFollowUp}]`
      : cleanedNotes || null;
    // Phase 1 dual-write: sync next_follow_up_at whenever nextFollowUp is explicitly provided
    if (input.nextFollowUp !== undefined) {
      companyUpdates.nextFollowUpAt = desiredFollowUp
        ? (() => { const ms = parseFollowUpMs(desiredFollowUp); return ms ? new Date(ms) : null; })()
        : null;
    }
  }

  // Auto-clear terminal outcome when phone is changed or when explicitly reset/approved.
  // "Wrong number" must come from the real latest call outcome, not from any note that merely
  // contains the word "wrong" (e.g. "wrong extension, call the main line").
  const isWrongNumberInNotes = parseCallLog(company.notes)[0]?.outcome === "WRONG_NUMBER";
  const isPhoneChanged =
    companyUpdates.phoneDisplay !== undefined &&
    companyUpdates.phoneDisplay !== null &&
    companyUpdates.phoneDisplay !== company.phoneDisplay;

  if (input.resetCallOutcome || (isPhoneChanged && isWrongNumberInNotes) || input.status === "APPROVED") {
    companyUpdates.status = "APPROVED";
    companyUpdates.dealStage = "NONE";
    companyUpdates.dealValueUsd = null;
    const baseNotes = companyUpdates.notes !== undefined ? (companyUpdates.notes || "") : (company.notes || "");
    let sanitizedNotes = baseNotes
      .replace(/\(Wrong Number\)/gi, "(Number Corrected)")
      .replace(/\(Not Interested\)/gi, "(Outcome Reset)");
    if (input.nextFollowUp === undefined && (input.resetCallOutcome || isPhoneChanged)) {
      sanitizedNotes = stripFollowUpTags(sanitizedNotes);
      // Phase 1: clear the indexed column when the notes follow-up tag is stripped
      companyUpdates.nextFollowUpAt = null;
    }
    companyUpdates.notes = sanitizedNotes || null;
  }

  // If caller wrote a call note while status was still APPROVED/SYNCED, auto-advance lifecycle status
  if (
    autoLoggedOutcome &&
    input.status === undefined &&
    (company.status === "APPROVED" || company.status === "SYNCED")
  ) {
    companyUpdates.status = outcomeToLifecycleStatus(autoLoggedOutcome);
  }

  await db
    .update(companies)
    .set(companyUpdates)
    .where(eq(companies.id, input.companyId));

  if (autoLoggedOutcome) {
    await audit(db, {
      actor,
      action: "caller.call_logged",
      entityType: "company",
      entityId: input.companyId,
      companyId: input.companyId,
      details: {
        callOutcome: autoLoggedOutcome,
        nextStatus: companyUpdates.status || company.status,
        previousStatus: company.status,
        attemptNumber: parseCallLog(companyUpdates.notes || company.notes).length,
        notes: autoLoggedNoteText,
        source: "inline_crm_note",
      },
    });
  }

  // Update or create primary contact if contact fields were provided
  if (
    input.contactName !== undefined ||
    input.contactTitle !== undefined ||
    input.contactEmail !== undefined ||
    input.contactPhone !== undefined ||
    input.contactLinkedin !== undefined
  ) {
    const existingContacts = await db
      .select()
      .from(contacts)
      .where(and(eq(contacts.companyId, input.companyId), eq(contacts.status, "ACTIVE")));

    const cName = input.contactName?.trim() || null;
    const cTitle = input.contactTitle?.trim() || null;
    const cEmail = input.contactEmail?.trim().toLowerCase() || null;
    const cPhoneRaw = input.contactPhone?.trim() || input.phone?.trim() || null;
    const parsedPhone = cPhoneRaw ? cleanPhone(cPhoneRaw) : null;
    const cPhoneDisplay = parsedPhone ? parsedPhone.display : cPhoneRaw;
    const cPhoneE164 = parsedPhone ? parsedPhone.e164 : null;

    if (existingContacts.length > 0) {
      const primary = existingContacts[0]!;
      await db
        .update(contacts)
        .set({
          name: cName ?? primary.name,
          title: cTitle ?? primary.title,
          roleClass: cTitle ? classifyTitle(cTitle) : primary.roleClass,
          email: cEmail !== undefined ? cEmail : primary.email,
          emailType: cEmail ? classifyEmail(cEmail, company.domain) : primary.emailType,
          phoneDisplay: cPhoneDisplay ?? primary.phoneDisplay,
          phoneE164: cPhoneE164 ?? primary.phoneE164,
          sourceUrl: input.contactLinkedin !== undefined ? (input.contactLinkedin?.trim() || null) : primary.sourceUrl,
          verified: true,
          provenance: "HUMAN_CONFIRMED",
          updatedAt: new Date(),
        })
        .where(eq(contacts.id, primary.id));

      if (input.contactLinkedin && input.contactLinkedin.trim()) {
        await setFact(db, {
          companyId: input.companyId,
          field: "linkedin",
          value: input.contactLinkedin.trim(),
          confidence: 1.0,
          provenance: "HUMAN_CONFIRMED",
          sourceType: "manual_entry",
          evidenceText: `Decision Maker LinkedIn confirmed by ${actor}: ${input.contactLinkedin.trim()}`,
          actor,
        });
      }
    } else if (cName || cEmail || cPhoneDisplay) {
      await db.insert(contacts).values({
        companyId: input.companyId,
        name: cName,
        title: cTitle || "Decision Maker",
        roleClass: classifyTitle(cTitle || "Owner"),
        email: cEmail,
        emailType: classifyEmail(cEmail, company.domain),
        phoneDisplay: cPhoneDisplay,
        phoneE164: cPhoneE164,
        phoneType: "DIRECT",
        verified: true,
        confidence: 1.0,
        provenance: "HUMAN_CONFIRMED",
        sourceType: "manual_entry",
      });
    }
  }

  await audit(db, {
    actor,
    action: "crm.lead_updated",
    entityType: "company",
    entityId: input.companyId,
    companyId: input.companyId,
    details: {
      updatedFields: Object.keys(companyUpdates),
      // Safety net: the full previous notes are kept in the audit trail whenever notes are rewritten.
      ...(companyUpdates.notes !== undefined && companyUpdates.notes !== company.notes
        ? { previousNotes: company.notes }
        : {}),
    },
  });

  return {
    updatedNotes:
      companyUpdates.notes !== undefined ? companyUpdates.notes : company.notes,
    nextStatus: (companyUpdates.status ?? company.status) as LifecycleStatus,
  };
}

async function updateLeadStatusQuickInTransaction(
  db: Db,
  companyId: string,
  status: LifecycleStatus,
  actor: string
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus }> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1)
    .for("update");

  const mappedOutcome = lifecycleStatusToOutcome(status);
  let nextNotes = company?.notes ?? null;
  const existingLogs = parseCallLog(nextNotes);

  if (mappedOutcome && (!existingLogs[0] || existingLogs[0].outcome !== mappedOutcome)) {
    const timeStr = formatCallerTimeStr();
    const label = CALL_STATUS_DEFS[mappedOutcome].noteLabel || status;
    const noteBody = getDefaultCallNote(mappedOutcome);
    const newEntry = `[${timeStr} • ${actor || "Caller"} (${label})]: ${noteBody}`;
    nextNotes = prependLogEntry(nextNotes, newEntry, extractLatestFollowUp(nextNotes));
  }

  await db
    .update(companies)
    .set({
      status,
      dealStage: status === "MEETING_BOOKED" ? "MEETING_BOOKED" : "NONE",
      ...(status !== "MEETING_BOOKED" ? { dealValueUsd: null } : {}),
      ...(nextNotes !== (company?.notes ?? null) ? { notes: nextNotes } : {}),
      updatedAt: new Date(),
    })
    .where(eq(companies.id, companyId));

  await audit(db, {
    actor,
    action: "crm.status_changed",
    entityType: "company",
    entityId: companyId,
    companyId,
    details: { status },
  });

  if (mappedOutcome) {
    await audit(db, {
      actor,
      action: "caller.call_logged",
      entityType: "company",
      entityId: companyId,
      companyId,
      details: {
        callOutcome: mappedOutcome,
        nextStatus: status,
        previousStatus: company?.status,
        attemptNumber: existingLogs.length + 1,
        notes: getDefaultCallNote(mappedOutcome),
        source: "status_quick_change",
      },
    });
  }

  return { updatedNotes: nextNotes, nextStatus: status };
}

async function updateLeadFollowUpInTransaction(
  db: Db,
  companyId: string,
  followUpDate: string | null,
  note: string | null | undefined,
  actor: string
): Promise<{ updatedNotes: string | null; nextFollowUp: string | null }> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1)
    .for("update");

  if (!company) throw new Error("Lead not found");

  const cleanedExisting = stripFollowUpTags(company.notes);
  const appendedBody = note?.trim()
    ? cleanedExisting
      ? `${cleanedExisting}\n[Follow-Up Note ${new Date().toISOString().slice(0, 10)}] ${note.trim()}`
      : `[Follow-Up Note ${new Date().toISOString().slice(0, 10)}] ${note.trim()}`
    : cleanedExisting;

  const trimmedDate = followUpDate?.trim() || null;
  const finalNotes = trimmedDate
    ? appendedBody
      ? `[Next Follow-up Scheduled: ${trimmedDate}]\n${appendedBody}`
      : `[Next Follow-up Scheduled: ${trimmedDate}]`
    : appendedBody || null;

  await db
    .update(companies)
    .set({
      notes: finalNotes,
      updatedAt: new Date(),
      // Phase 1 dual-write: keep next_follow_up_at in sync with the notes tag
      nextFollowUpAt: trimmedDate
        ? (() => { const ms = parseFollowUpMs(trimmedDate); return ms ? new Date(ms) : null; })()
        : null,
    })
    .where(eq(companies.id, companyId));

  await audit(db, {
    actor,
    action: trimmedDate ? "crm.followup_scheduled" : "crm.followup_cleared",
    entityType: "company",
    entityId: companyId,
    companyId,
    details: { followUpDate: trimmedDate, note: note || null },
  });

  return { updatedNotes: finalNotes, nextFollowUp: trimmedDate };
}

async function resetLeadCallStatusInTransaction(
  db: Db,
  params: {
    companyId: string;
    newPhone?: string | null;
    clearFollowUp?: boolean;
    reason?: string | null;
    actor: string;
  }
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus; phoneDisplay: string | null }> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, params.companyId))
    .limit(1)
    .for("update");

  if (!company) throw new Error("Lead not found");

  const companyUpdates: Record<string, any> = {
    status: "APPROVED" as LifecycleStatus,
    dealStage: "NONE",
    dealValueUsd: null,
    updatedAt: new Date(),
  };

  if (params.newPhone !== undefined && params.newPhone !== null) {
    if (params.newPhone.trim()) {
      const p = cleanPhone(params.newPhone.trim());
      companyUpdates.phoneDisplay = p ? p.display : params.newPhone.trim();
      companyUpdates.phoneE164 = p ? p.e164 : null;
      const [primaryContact] = await db
        .select()
        .from(contacts)
        .where(and(eq(contacts.companyId, params.companyId), eq(contacts.status, "ACTIVE")))
        .limit(1);
      if (primaryContact) {
        await db
          .update(contacts)
          .set({ phoneDisplay: companyUpdates.phoneDisplay, phoneE164: companyUpdates.phoneE164, updatedAt: new Date() })
          .where(eq(contacts.id, primaryContact.id));
      }
    } else {
      companyUpdates.phoneDisplay = null;
      companyUpdates.phoneE164 = null;
    }
  }

  let cleanNotes = (company.notes || "")
    .replace(/\(Wrong Number\)/gi, "(Number Corrected)")
    .replace(/\(Not Interested\)/gi, "(Outcome Reset)");

  if (params.clearFollowUp !== false) {
    cleanNotes = stripFollowUpTags(cleanNotes);
    // Phase 1: clear the indexed column in sync with stripping the notes tag
    companyUpdates.nextFollowUpAt = null;
  }

  const timeStr = formatCallerTimeStr();
  const resetLog = `[${timeStr} • ${params.actor || "Owner"} (Ready to Call)]: ${
    params.reason || "Call outcome reset to Ready to Call / Re-queued for dialing."
  }`;
  const finalNotes = cleanNotes ? `${resetLog}\n${cleanNotes}` : resetLog;
  companyUpdates.notes = finalNotes;

  await db
    .update(companies)
    .set(companyUpdates)
    .where(eq(companies.id, params.companyId));

  await audit(db, {
    actor: params.actor,
    action: "caller.outcome_reset",
    entityType: "company",
    entityId: params.companyId,
    companyId: params.companyId,
    details: {
      previousStatus: company.status,
      nextStatus: "APPROVED",
      newPhone: params.newPhone || null,
      reason: params.reason || null,
    },
  });

  return {
    updatedNotes: finalNotes,
    nextStatus: "APPROVED",
    phoneDisplay: companyUpdates.phoneDisplay !== undefined ? companyUpdates.phoneDisplay : company.phoneDisplay,
  };
}

async function deleteCallLogEntryInTransaction(
  db: Db,
  companyId: string,
  logIndex: number,
  actor: string
): Promise<{ updatedNotes: string | null; nextStatus: LifecycleStatus }> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1)
    .for("update");

  if (!company) throw new Error("Lead not found");

  const rawNotes = company.notes || "";
  const followUp = extractLatestFollowUp(rawNotes);
  const clean = stripFollowUpTags(rawNotes);

  const lines = clean.split("\n");
  const callLogLines: string[] = [];
  const systemLines: string[] = [];

  lines.forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (isSystemNoteLine(trimmed)) {
      systemLines.push(trimmed);
    } else {
      callLogLines.push(trimmed);
    }
  });

  if (logIndex < 0 || logIndex >= callLogLines.length) {
    throw new Error("Call log entry index out of bounds");
  }

  const deletedEntry = callLogLines[logIndex];
  callLogLines.splice(logIndex, 1);

  const remainingLogText = callLogLines.join("\n");
  const systemText = systemLines.join("\n");
  const combinedBody = [remainingLogText, systemText].filter(Boolean).join("\n");

  const remainingLogs = parseCallLog(remainingLogText || null);
  const keepFollowUp = remainingLogs.length > 0 ? followUp : null;

  const finalNotes = keepFollowUp
    ? combinedBody
      ? `[Next Follow-up Scheduled: ${keepFollowUp}]\n${combinedBody}`
      : `[Next Follow-up Scheduled: ${keepFollowUp}]`
    : combinedBody || null;

  // Recalculate status from remaining logs
  let nextStatus: LifecycleStatus = "APPROVED";
  if (remainingLogs.length > 0 && remainingLogs[0]) {
    const latestOutcome = remainingLogs[0].outcome;
    nextStatus = outcomeToLifecycleStatus(latestOutcome);
  } else {
    nextStatus = "APPROVED";
  }

  await db
    .update(companies)
    .set({
      notes: finalNotes,
      status: nextStatus,
      ...(nextStatus !== "MEETING_BOOKED" ? { dealStage: "NONE" as DealStage, dealValueUsd: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(companies.id, companyId));

  await audit(db, {
    actor,
    action: "caller.call_log_deleted",
    entityType: "company",
    entityId: companyId,
    companyId,
    details: {
      deletedLine: deletedEntry,
      remainingLogsCount: remainingLogs.length,
      nextStatus,
    },
  });

  return { updatedNotes: finalNotes, nextStatus };
}

export interface CreateManualCrmLeadInput {
  marketId: string;
  name: string;
  phone: string;
  website?: string | null;
  city?: string | null;
  state?: string | null;
  address?: string | null;
  contactName?: string | null;
  contactTitle?: string | null;
  contactEmail?: string | null;
  nextFollowUp?: string | null;
  notes?: string | null;
  assignedMemberId?: string | null;
  assignedMemberName?: string | null;
  resetCallOutcome?: boolean;
}

export async function createManualCrmLead(
  db: Db,
  input: CreateManualCrmLeadInput,
  actor: string
): Promise<CallerLeadView> {
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error("Company name is required.");

  const p = cleanPhone(input.phone.trim());
  const phoneDisplay = p ? p.display : input.phone.trim();
  const phoneE164 = p ? p.e164 : null;

  const w = input.website?.trim() ? normalizeWebsite(input.website.trim()) : null;
  const website = w && w.ok ? w.value.url : input.website?.trim() || null;
  const domain = w && w.ok ? w.value.domain : null;

  const city = input.city?.trim() || null;
  const state = input.state?.trim().toUpperCase() || "TX";
  const address = input.address?.trim() || null;

  const followUp = input.nextFollowUp?.trim() || null;
  const rawNote = input.notes?.trim() || null;
  const combinedNotes = followUp
    ? rawNote
      ? `[Next Follow-up Scheduled: ${followUp}]\n${rawNote}`
      : `[Next Follow-up Scheduled: ${followUp}]`
    : rawNote;

  const [created] = await db
    .insert(companies)
    .values({
      marketId: input.marketId,
      name: cleanName,
      nameKey: normalizeCompanyName(cleanName),
      website,
      domain,
      phoneDisplay,
      phoneE164,
      address,
      city,
      cityKey: city?.toLowerCase() || null,
      state,
      status: "APPROVED",
      discoveredVia: "manual_crm_entry",
      approvedAt: new Date(),
      approvedBy: actor,
      notes: combinedNotes,
      assignedMemberId: input.assignedMemberId || null,
      assignedMemberName: input.assignedMemberName || null,
    })
    .returning();

  const companyId = created!.id;

  const cName = input.contactName?.trim() || null;
  const cTitle = input.contactTitle?.trim() || "Owner / Decision Maker";
  const cEmail = input.contactEmail?.trim().toLowerCase() || null;

  if (cName || cEmail || phoneDisplay) {
    const validContactName = cName ? (cleanPersonName(cName) || cName) : null;
    await db.insert(contacts).values({
      companyId,
      name: validContactName,
      title: cTitle,
      roleClass: classifyTitle(cTitle),
      email: cEmail,
      emailType: classifyEmail(cEmail, domain),
      phoneDisplay,
      phoneE164,
      phoneType: "DIRECT",
      verified: true,
      confidence: 1.0,
      provenance: "HUMAN_CONFIRMED",
      sourceType: "manual_entry",
    });
  }

  await db.insert(leadScores).values({
    companyId,
    icpScore: 88,
    researchConfidence: 95,
    grade: "A",
    breakdown: { manualEntry: true },
  });

  await audit(db, {
    actor,
    action: "crm.lead_created",
    entityType: "company",
    entityId: companyId,
    companyId,
    details: { name: cleanName, phone: phoneDisplay },
  });

  return {
    companyId,
    name: cleanName,
    website,
    phone: phoneDisplay,
    address,
    city,
    state,
    status: "APPROVED",
    icpScore: 88,
    confidence: 95,
    grade: "A",
    bestContact: {
      name: cName || "Owner / Managing Director",
      title: cTitle,
      phone: phoneDisplay,
      email: cEmail,
      grade: "A",
    },
    replacement: "UNKNOWN",
    installation: "UNKNOWN",
    financing: "UNKNOWN",
    software: "UNKNOWN",
    facts: {},
    financingObserved: false,
    installSignalObserved: false,
    onlineBookingObserved: false,
    researchSummary: "Added directly to Leads CRM.",
    notes: combinedNotes,
    nextFollowUp: followUp,
    assignedMemberId: input.assignedMemberId || null,
    assignedMemberName: input.assignedMemberName || null,
    createdAt: created?.createdAt ? (created.createdAt instanceof Date ? created.createdAt.toISOString() : String(created.createdAt)) : new Date().toISOString(),
    approvedAt: created?.approvedAt ? (created.approvedAt instanceof Date ? created.approvedAt.toISOString() : String(created.approvedAt)) : new Date().toISOString(),
  };
}

export async function deleteCrmLead(
  db: Db,
  companyId: string,
  actor: string
): Promise<void> {
  await db
    .update(companies)
    .set({
      status: "REJECTED",
      updatedAt: new Date(),
    })
    .where(eq(companies.id, companyId));

  await audit(db, {
    actor,
    action: "crm.lead_removed",
    entityType: "company",
    entityId: companyId,
    companyId,
    details: { archivedAs: "REJECTED" },
  });
}

export async function assignLeadToMember(
  db: Db,
  companyId: string,
  memberId: string | null,
  memberName: string | null,
  actor: string
): Promise<void> {
  const [company] = await db
    .select({
      id: companies.id,
      name: companies.name,
      status: companies.status,
      assignedMemberId: companies.assignedMemberId,
    })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);

  const prevMemberId = company?.assignedMemberId;
  const preApprovalStatuses = [
    "NEW",
    "ENRICHED",
    "IN_REVIEW",
    "DISCOVERED",
    "RESEARCHING",
    "RESEARCHED",
    "NEEDS_REVIEW",
    "DISQUALIFIED",
  ];
  const shouldPromoteToApproved =
    Boolean(memberId) && company && preApprovalStatuses.includes(company.status);

  await db
    .update(companies)
    .set({
      assignedMemberId: memberId || null,
      assignedMemberName: memberName || null,
      ...(shouldPromoteToApproved
        ? {
            status: "APPROVED",
            approvedAt: new Date(),
            approvedBy: actor,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(companies.id, companyId));

  await audit(db, {
    actor,
    action: memberId ? "lead.assigned" : "lead.unassigned",
    entityType: "company",
    entityId: companyId,
    details: { assignedMemberId: memberId || null, assignedMemberName: memberName || null },
  });

  // Phase 2: Ensure caller has a mandatory open task for the assigned lead
  await ensureAssignmentTask(db, {
    companyId,
    memberId: memberId || null,
    memberName: memberName || null,
    actor,
  });

  try {
    if (memberId) {
      await createNotification(db, {
        recipientMemberId: memberId,
        title: "Lead Assigned to Your Queue",
        message: `"${company?.name || "A lead"}" was assigned to you by ${actor}. Ready to dial.`,
        category: "lead_assigned",
        link: "/caller",
        entityType: "company",
        entityId: companyId,
      });
    } else if (prevMemberId) {
      await createNotification(db, {
        recipientMemberId: prevMemberId,
        title: "Lead Unassigned",
        message: `"${company?.name || "A lead"}" was unassigned from your queue by ${actor}.`,
        category: "lead_unassigned",
        link: "/caller",
        entityType: "company",
        entityId: companyId,
      });
    }
  } catch {
    // Non-blocking notification dispatch
  }
}

export async function autoDistributeLeads(
  db: Db,
  marketId: string,
  members: Array<{ id: string; name: string }>,
  actor: string
): Promise<{ distributedCount: number }> {
  if (members.length === 0) return { distributedCount: 0 };

  const unassigned = await db
    .select({ id: companies.id })
    .from(companies)
    .where(
      and(
        eq(companies.marketId, marketId),
        inArray(companies.status, ["APPROVED", "CALLING", "SYNCED"]),
        sql`(${companies.assignedMemberId} IS NULL OR ${companies.assignedMemberId} = '')`
      )
    );

  if (unassigned.length === 0) return { distributedCount: 0 };

  const distributionCounts: Record<string, { count: number; name: string }> = {};
  for (const m of members) {
    distributionCounts[m.id] = { count: 0, name: m.name };
  }

  let idx = 0;
  for (const row of unassigned) {
    const targetMember = members[idx % members.length]!;
    await db
      .update(companies)
      .set({
        assignedMemberId: targetMember.id,
        assignedMemberName: targetMember.name,
        updatedAt: new Date(),
      })
      .where(eq(companies.id, row.id));
    if (distributionCounts[targetMember.id]) {
      distributionCounts[targetMember.id]!.count++;
    // Phase 2: Ensure task for auto-distributed lead
    await ensureAssignmentTask(db, {
      companyId: row.id,
      memberId: targetMember.id,
      memberName: targetMember.name,
      actor,
    });
    }
    idx++;
  }

  await audit(db, {
    actor,
    action: "lead.auto_distributed",
    entityType: "market",
    entityId: marketId,
    details: { distributedCount: unassigned.length, membersCount: members.length },
  });

  try {
    for (const [mId, meta] of Object.entries(distributionCounts)) {
      if (meta.count > 0) {
        await createNotification(db, {
          recipientMemberId: mId,
          title: "New Leads Auto-Assigned",
          message: `${meta.count} leads were distributed to your queue by ${actor}. Ready to dial.`,
          category: "lead_assigned",
          link: "/caller",
          entityType: "market",
          entityId: marketId,
        });
      }
    }
  } catch {
    // Non-blocking
  }

  return { distributedCount: unassigned.length };
}

async function updateLeadSmartFieldInTransaction(
  db: Db,
  companyId: string,
  fieldKey: string,
  value: string,
  actor: string
): Promise<{ nextStatus: LifecycleStatus; updatedNotes: string | null }> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1)
    .for("update");

  if (!company) throw new Error("Lead not found");

  const trimmedVal = value.trim();
  const currentFacts = ((company.facts as Record<string, any>) || {});
  const updatedFacts = {
    ...currentFacts,
    [fieldKey]: {
      value: trimmedVal,
      confidence: 1.0,
      provenance: "HUMAN_CONFIRMED",
      sourceType: "manual_entry",
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    },
  };

  const lowerVal = trimmedVal.toLowerCase();
  const isDefaultPlaceholder =
    !trimmedVal ||
    lowerVal === "ask on call" ||
    lowerVal === "verify on call" ||
    lowerVal === "unknown";

  const inferredOutcome = !isDefaultPlaceholder
    ? outcomeKeyFromEnum(trimmedVal) || inferOutcomeFromText(trimmedVal) || "CONNECTED"
    : null;

  let nextStatus = company.status as LifecycleStatus;
  let nextNotes = company.notes;
  const existingLogs = parseCallLog(company.notes);

  if (inferredOutcome) {
    if (company.status === "APPROVED" || company.status === "SYNCED") {
      nextStatus = outcomeToLifecycleStatus(inferredOutcome);
    }
    if (existingLogs.length === 0) {
      const timeStr = formatCallerTimeStr();
      const label = CALL_STATUS_DEFS[inferredOutcome].noteLabel || "Connected / Spoke";
      const prettyField = fieldKey
        .replace(/^custom_/, "")
        .replace(/_[a-z0-9]{4}$/, "")
        .replace(/_/g, " ");
      const noteBody = `Confirmed ${prettyField}: ${trimmedVal}`;
      const newEntry = `[${timeStr} • ${actor || "Caller"} (${label})]: ${noteBody}`;
      nextNotes = prependLogEntry(company.notes, newEntry, extractLatestFollowUp(company.notes));
    }
  }

  await db
    .update(companies)
    .set({
      facts: updatedFacts as any,
      status: nextStatus,
      notes: nextNotes,
      updatedAt: new Date(),
    })
    .where(eq(companies.id, companyId));

  await audit(db, {
    actor,
    action: "crm.smart_field_updated",
    entityType: "company",
    entityId: companyId,
    companyId,
    details: { fieldKey, value: trimmedVal, nextStatus },
  });

  if (inferredOutcome && existingLogs.length === 0) {
    await audit(db, {
      actor,
      action: "caller.call_logged",
      entityType: "company",
      entityId: companyId,
      companyId,
      details: {
        callOutcome: inferredOutcome,
        nextStatus,
        previousStatus: company.status,
        attemptNumber: 1,
        notes: `Confirmed ${fieldKey}: ${trimmedVal}`,
        source: "smart_field_qualification",
      },
    });
  }

  return { nextStatus, updatedNotes: nextNotes };
}

export async function getCustomCrmColumns(
  db: Db,
  marketId: string
): Promise<CustomCrmColumn[]> {
  const key = `crm_custom_columns_${marketId}`;
  const [row] = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, key))
    .limit(1);

  if (!row || !Array.isArray(row.value)) return [];
  return row.value as CustomCrmColumn[];
}

export async function addCustomCrmColumn(
  db: Db,
  marketId: string,
  label: string,
  options: string[],
  actor: string
): Promise<CustomCrmColumn[]> {
  const cleanLabel = label.trim();
  if (!cleanLabel) throw new Error("Column name is required.");

  const existing = await getCustomCrmColumns(db, marketId);
  const slugKey =
    "custom_" +
    cleanLabel
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") +
    "_" +
    Date.now().toString(36).slice(-4);

  const nextCol: CustomCrmColumn = {
    key: slugKey,
    label: cleanLabel,
    options: options.map((o) => o.trim()).filter(Boolean),
  };

  const updated = [...existing, nextCol];
  const settingKey = `crm_custom_columns_${marketId}`;

  await db
    .insert(systemSettings)
    .values({ key: settingKey, value: updated as never })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: updated as never, updatedAt: new Date() },
    });

  await audit(db, {
    actor,
    action: "crm.custom_column_added",
    entityType: "market",
    entityId: marketId,
    details: nextCol as unknown as Record<string, unknown>,
  });

  return updated;
}

export async function deleteCustomCrmColumn(
  db: Db,
  marketId: string,
  columnKey: string,
  actor: string
): Promise<CustomCrmColumn[]> {
  const existing = await getCustomCrmColumns(db, marketId);
  const updated = existing.filter((c) => c.key !== columnKey);
  const settingKey = `crm_custom_columns_${marketId}`;

  await db
    .insert(systemSettings)
    .values({ key: settingKey, value: updated as never })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: updated as never, updatedAt: new Date() },
    });

  await audit(db, {
    actor,
    action: "crm.custom_column_deleted",
    entityType: "market",
    entityId: marketId,
    details: { columnKey },
  });

  return updated;
}

export async function assignBulkLeadsToCaller(
  db: Db,
  params: {
    marketId: string;
    memberId: string | null;
    memberName: string | null;
    count?: number;
    onlyUnassigned?: boolean;
    actor: string;
  }
): Promise<{ assignedCount: number }> {
  const callerStatuses: LifecycleStatus[] = [
    "APPROVED",
    "SYNCED",
    "CALLING",
    "CONNECTED",
    "PAIN_FOUND",
    "MEETING_BOOKED",
    "QUALIFIED",
    "NURTURE",
  ];

  const conditions = [
    ...(params.marketId && params.marketId.trim() !== "" ? [eq(companies.marketId, params.marketId)] : []),
    inArray(companies.status, callerStatuses),
  ];

  if (params.onlyUnassigned !== false) {
    conditions.push(
      sql`(${companies.assignedMemberId} IS NULL OR ${companies.assignedMemberId} = '')`
    );
  }

  const rows = await db
    .select({ id: companies.id })
    .from(companies)
    .where(and(...conditions))
    .orderBy(desc(companies.updatedAt))
    .limit(params.count && params.count > 0 ? params.count : 500);

  if (rows.length === 0) return { assignedCount: 0 };

  const ids = rows.map((r) => r.id);
  await db
    .update(companies)
    .set({
      assignedMemberId: params.memberId || null,
      assignedMemberName: params.memberName || null,
      updatedAt: new Date(),
    })
    .where(inArray(companies.id, ids));

  await audit(db, {
    actor: params.actor,
    action: params.memberId ? "lead.bulk_assigned_to_caller" : "lead.bulk_unassigned",
    entityType: "market",
    entityId: params.marketId,
    details: {
      assignedCount: ids.length,
      memberId: params.memberId || null,
      memberName: params.memberName || null,
    },
  });

  try {
    if (params.memberId) {
      await createNotification(db, {
        recipientMemberId: params.memberId,
        title: "Batch Leads Assigned",
        message: `${ids.length} leads were assigned to your calling queue by ${params.actor}. Ready to dial.`,
        category: "lead_assigned",
        link: "/caller",
        entityType: "market",
        entityId: params.marketId,
      });
    }
  } catch {
    // Non-blocking
  }

  return { assignedCount: ids.length };
}

export async function unassignCallerLeads(
  db: Db,
  params: { marketId: string; memberId: string; actor: string }
): Promise<{ unassignedCount: number }> {
  const rows = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(eq(companies.assignedMemberId, params.memberId));

  if (rows.length === 0) return { unassignedCount: 0 };

  const ids = rows.map((r) => r.id);
  await db
    .update(companies)
    .set({
      assignedMemberId: null,
      assignedMemberName: null,
      updatedAt: new Date(),
    })
    .where(inArray(companies.id, ids));

  // Phase 2: Ensure assignment tasks for bulk unassigned leads
  for (const id of ids) {
    await ensureAssignmentTask(db, {
      companyId: id,
      memberId: null,
      memberName: null,
      actor: params.actor,
    });
  }

  await audit(db, {
    actor: params.actor,
    action: "lead.bulk_unassigned",
    entityType: "market",
    entityId: params.marketId,
    details: {
      unassignedCount: ids.length,
      memberId: params.memberId,
    },
  });

  try {
    await createNotification(db, {
      recipientMemberId: params.memberId,
      title: "Queue Unassigned",
      message: `${ids.length} leads were unassigned from your queue by ${params.actor}.`,
      category: "lead_unassigned",
      link: "/caller",
      entityType: "market",
      entityId: params.marketId,
    });
  } catch {
    // Non-blocking
  }

  return { unassignedCount: ids.length };
}

/**
 * Phase 6: Update company deal stage (manual advancement or auto-sync)
 * Aligns dealStage with qualificationStatus and companies.status while preserving audit history.
 */
export async function updateCompanyDealStage(
  db: Db,
  input: {
    companyId: string;
    dealStage: DealStage;
    dealValueUsd?: number | null;
    actor: string;
    notes?: string | null;
  }
): Promise<{ ok: boolean }> {
  const [company] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .limit(1);

  if (!company) {
    throw new Error(`Company not found: ${input.companyId}`);
  }

  const prevStage = (company.dealStage as DealStage) || "NONE";
  const newStage = input.dealStage;

  let nextStatus = company.status;
  let nextQualification: QualificationStatus =
    (company.qualificationStatus as QualificationStatus) || "UNQUALIFIED";

  if (newStage === "MEETING_BOOKED") {
    nextStatus = "MEETING_BOOKED";
    nextQualification = "QUALIFIED";
  } else if (newStage === "DISCOVERY") {
    nextStatus = "DISCOVERY";
    nextQualification = "QUALIFIED";
  } else if (newStage === "PROPOSAL") {
    nextStatus = "PROPOSAL";
    nextQualification = "QUALIFIED";
  } else if (newStage === "NEGOTIATION") {
    nextStatus = "PILOT";
    nextQualification = "QUALIFIED";
  } else if (newStage === "CLOSED_WON") {
    nextStatus = "CLOSED";
    nextQualification = "QUALIFIED";
  } else if (newStage === "CLOSED_LOST") {
    nextStatus = "LOST";
    nextQualification = "DISQUALIFIED";
  }

  const now = new Date();
  const timeStr = now.toLocaleString("en-US", {
    timeZone: CALLER_TIMEZONE,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  const dealValStr =
    input.dealValueUsd != null
      ? ` • Deal Value: $${input.dealValueUsd.toLocaleString()}`
      : "";
  const customNotesStr = input.notes?.trim() ? ` — ${input.notes.trim()}` : "";
  const logEntry = `[${timeStr} • ${input.actor} (Deal Stage Updated)]: Stage changed from ${prevStage} to ${newStage}${dealValStr}${customNotesStr}`;

  const updatedNotes = prependLogEntry(company.notes, logEntry, null);

  await db
    .update(companies)
    .set({
      dealStage: newStage,
      qualificationStatus: nextQualification,
      status: nextStatus as never,
      ...(input.dealValueUsd !== undefined ? { dealValueUsd: input.dealValueUsd } : {}),
      notes: updatedNotes,
      updatedAt: now,
    })
    .where(eq(companies.id, input.companyId));

  await audit(db, {
    actor: input.actor,
    action: "company.deal_stage_updated",
    entityType: "company",
    entityId: input.companyId,
    details: {
      previousStage: prevStage,
      newStage,
      dealValueUsd: input.dealValueUsd,
      qualificationStatus: nextQualification,
      lifecycleStatus: nextStatus,
    },
  });

  return { ok: true };
}
