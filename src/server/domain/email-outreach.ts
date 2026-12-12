/**
 * Email-outreach pipeline for Product Marketing members.
 *
 * Product Marketing works over email, not phone. This module gives the same underlying CRM data a
 * completely email-native vocabulary (Not Emailed / Emailed / Replied / Interested / Demo Booked ...)
 * without touching the cold-calling data model: every email stage is stored using an existing call
 * outcome key, so lifecycle status, follow-up cadence and note parsing keep working unchanged, and
 * cold callers never see any of these labels.
 *
 * Pure TypeScript: safe for server and client bundles.
 */
import {
  CALL_STATUS_DEFS,
  deriveCallStatus,
  type CallOutcomeKey,
} from "./call-outcomes";
import { getLeadEmailStatus } from "./email-templates";

export type EmailStageKey =
  | "NEW"
  | "EMAILED"
  | "NO_REPLY"
  | "REPLIED"
  | "INTERESTED"
  | "DEMO_BOOKED"
  | "NOT_INTERESTED"
  | "BAD_EMAIL";

export interface EmailStageDef {
  key: EmailStageKey;
  label: string;
  /** Short label for compact tables / chips. */
  short: string;
  /** Call outcome key this stage is persisted as (null = no outcome logged yet). */
  storedOutcome: CallOutcomeKey | null;
  /** One line: what this stage means. */
  meaning: string;
  badge: string;
  dot: string;
  selected: string;
}

function fromCall(
  key: EmailStageKey,
  label: string,
  short: string,
  stored: CallOutcomeKey | null,
  meaning: string
): EmailStageDef {
  const base = CALL_STATUS_DEFS[stored ?? "UNTOUCHED"];
  return {
    key,
    label,
    short,
    storedOutcome: stored,
    meaning,
    badge: base.badge,
    dot: base.dot,
    selected: base.selected,
  };
}

export const EMAIL_STAGE_DEFS: Record<EmailStageKey, EmailStageDef> = {
  NEW: fromCall("NEW", "Not Emailed Yet", "New", null, "No outreach email has been sent or logged for this lead."),
  EMAILED: fromCall(
    "EMAILED",
    "Emailed · Awaiting Reply",
    "Emailed",
    "CALL_COMPLETED",
    "An outreach email went out and the lead has not replied yet."
  ),
  NO_REPLY: fromCall(
    "NO_REPLY",
    "No Reply",
    "No Reply",
    "NO_ANSWER",
    "Emailed (and followed up) but still no response."
  ),
  REPLIED: fromCall("REPLIED", "Replied", "Replied", "CONNECTED", "The lead answered your email."),
  INTERESTED: fromCall(
    "INTERESTED",
    "Interested · Wants Info",
    "Interested",
    "EMAIL_REQUESTED",
    "The lead asked for details, pricing or a deck."
  ),
  DEMO_BOOKED: fromCall("DEMO_BOOKED", "Demo Booked", "Demo", "MEETING_BOOKED", "A demo / call is agreed."),
  NOT_INTERESTED: fromCall(
    "NOT_INTERESTED",
    "Not Interested",
    "Declined",
    "NOT_INTERESTED",
    "The lead clearly declined."
  ),
  BAD_EMAIL: fromCall(
    "BAD_EMAIL",
    "Bounced · Bad Email",
    "Bounced",
    "WRONG_NUMBER",
    "Email bounced or the address belongs to someone else."
  ),
};

/** Order shown in outcome pickers (NEW is automatic, never picked). */
export const EMAIL_OUTCOME_ORDER: EmailStageKey[] = [
  "EMAILED",
  "NO_REPLY",
  "REPLIED",
  "INTERESTED",
  "DEMO_BOOKED",
  "NOT_INTERESTED",
  "BAD_EMAIL",
];

/** Order of the pipeline tabs. */
export const EMAIL_PIPELINE_ORDER: EmailStageKey[] = [
  "NEW",
  "EMAILED",
  "NO_REPLY",
  "REPLIED",
  "INTERESTED",
  "DEMO_BOOKED",
  "NOT_INTERESTED",
  "BAD_EMAIL",
];

/** Stages that are finished: no follow-up should be scheduled for them. */
export const EMAIL_TERMINAL_STAGES: ReadonlySet<EmailStageKey> = new Set([
  "DEMO_BOOKED",
  "NOT_INTERESTED",
  "BAD_EMAIL",
]);

export function deriveEmailStage(lead: {
  status?: string | null;
  notes?: string | null;
  facts?: Record<string, unknown> | null;
  nextFollowUp?: string | null;
  dealStage?: string | null;
}): { key: EmailStageKey; def: EmailStageDef; attempts: number } {
  const call = deriveCallStatus(lead);
  let key: EmailStageKey;
  if (lead.status === "NURTURE" && lead.notes && /\(Meeting No-Show\)/i.test(lead.notes)) {
    key = "REPLIED";
  } else {
  switch (call.key) {
    case "MEETING_BOOKED":
      key = "DEMO_BOOKED";
      break;
    case "NOT_INTERESTED":
      key = "NOT_INTERESTED";
      break;
    case "WRONG_NUMBER":
      key = "BAD_EMAIL";
      break;
    case "EMAIL_REQUESTED":
      key = "INTERESTED";
      break;
    case "CONNECTED":
    case "GATEKEEPER_BLOCKED":
      key = "REPLIED";
      break;
    case "NO_ANSWER":
      key = "NO_REPLY";
      break;
    case "CALL_COMPLETED":
      key = "EMAILED";
      break;
    default:
      key = getLeadEmailStatus(lead) === "SENT" ? "EMAILED" : "NEW";
  }
  }
  const attempts = key === "NEW" ? 0 : call.attempts;
  return { key, def: EMAIL_STAGE_DEFS[key], attempts };
}

/** Display-only relabel of the stored call-outcome labels inside a notes log. */
const NOTE_LABEL_MAP: Array<[RegExp, string]> = [
  [/\(Left Voicemail\)/g, "(Emailed)"],
  [/\(No Answer\)/g, "(No Reply)"],
  [/\(Wrong Number\)/g, "(Bounced / Bad Email)"],
  [/\(Connected \/ Spoke\)/g, "(Replied)"],
  [/\(Email Requested\)/g, "(Interested · Wants Info)"],
  [/\(Meeting Booked\)/g, "(Demo Booked)"],
  [/\(Gatekeeper\)/g, "(Replied · Not Decision Maker)"],
];

export function emailizeNotes(notes: string | null | undefined): string {
  if (!notes) return "";
  let out = notes;
  for (const [re, label] of NOTE_LABEL_MAP) out = out.replace(re, label);
  return out;
}

/** Neutral, ICP-agnostic intro draft: nothing industry specific is baked in. */
export function buildOutreachDraft(input: {
  companyName: string;
  contactName?: string | null;
  city?: string | null;
  senderName?: string | null;
}): { subject: string; body: string } {
  const first = input.contactName ? input.contactName.trim().split(/\s+/)[0] : "";
  const greeting = first ? `Hi ${first},` : "Hi there,";
  const place = input.city ? ` in ${input.city}` : "";
  const sender = (input.senderName || "").trim();
  return {
    subject: `Quick question for ${input.companyName}`,
    body: `${greeting}\n\nI came across ${input.companyName}${place} and wanted to reach out directly.\n\n[One line on what you offer and the result it creates for teams like theirs.]\n\nWould you be open to a quick look this week?\n\nBest,\n${sender}`,
  };
}
