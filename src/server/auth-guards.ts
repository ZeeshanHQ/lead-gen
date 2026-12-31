/**
 * Server-side authorization, company/niche isolation, secret redaction,
 * and constant-time comparison helpers.
 */
import { timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "./db/client";
import { companies, markets } from "./db/schema";
import { getActiveTeamMember } from "./repo/team";
import type { PermissionKey, TeamMember } from "./domain/team";
import type { DialerConfig } from "./domain/dialer";
import type { CalendlyConfig } from "./domain/calendly";

export async function requireAuthenticatedMember(db: Db): Promise<{
  activeMember: TeamMember;
  allMembers: TeamMember[];
}> {
  const ctx = await getActiveTeamMember(db);
  if (!ctx.activeMember || ctx.activeMember.id === "guest") {
    throw new Error("Unauthorized: Please sign in to continue.");
  }
  if (ctx.activeMember.status === "SUSPENDED") {
    throw new Error("Unauthorized: This account has been deactivated.");
  }
  return ctx;
}

export async function requireOwnerOrManager(db: Db): Promise<{
  activeMember: TeamMember;
  allMembers: TeamMember[];
}> {
  const ctx = await requireAuthenticatedMember(db);
  const m = ctx.activeMember;
  if (m.role !== "OWNER" && !m.permissions.manageTeamAndSettings) {
    throw new Error("Forbidden: Only Workspace Owners or Managers can perform this action.");
  }
  return ctx;
}

/**
 * Email automation (Instantly campaigns, Hot Replies, API-backed sends) is OWNER-ONLY by default.
 * Any other member needs the explicit `emailAutomation` permission granted by the Owner.
 */
export async function requireEmailAccess(db: Db): Promise<{
  activeMember: TeamMember;
  allMembers: TeamMember[];
}> {
  const ctx = await requireAuthenticatedMember(db);
  const m = ctx.activeMember;
  if (m.role !== "OWNER" && !m.permissions.emailAutomation) {
    throw new Error("Forbidden: Email automation is restricted to the Workspace Owner.");
  }
  return ctx;
}

export async function requirePermission(
  db: Db,
  perms: PermissionKey | PermissionKey[]
): Promise<{ activeMember: TeamMember; allMembers: TeamMember[] }> {
  const ctx = await requireAuthenticatedMember(db);
  const m = ctx.activeMember;
  if (m.role === "OWNER" || m.permissions.manageTeamAndSettings) {
    return ctx;
  }
  const required = Array.isArray(perms) ? perms : [perms];
  const hasAny = required.some((p) => Boolean(m.permissions[p]));
  if (!hasAny) {
    throw new Error("Forbidden: You do not have permission to perform this action.");
  }
  return ctx;
}

export async function isMemberAllowedInMarket(
  db: Db,
  member: TeamMember,
  marketId: string
): Promise<boolean> {
  if (member.role === "OWNER" || member.permissions.manageTeamAndSettings) {
    return true;
  }
  if (member.nicheScope !== "SELECTED" || member.allowedNicheIds.length === 0) {
    return true;
  }
  if (member.allowedNicheIds.includes(marketId)) return true;
  const [mkt] = await db
    .select({ id: markets.id, key: markets.key })
    .from(markets)
    .where(eq(markets.id, marketId))
    .limit(1);
  if (!mkt) return false;
  return (
    member.allowedNicheIds.includes(mkt.id) ||
    member.allowedNicheIds.includes(mkt.key)
  );
}

/**
 * Enforces strict tenant/niche + rep-assignment isolation on company mutations and detail views.
 */
export async function requireCompanyAccess(
  db: Db,
  companyId: string,
  member: TeamMember
): Promise<{ id: string; marketId: string; assignedMemberId: string | null }> {
  const [row] = await db
    .select({
      id: companies.id,
      marketId: companies.marketId,
      assignedMemberId: companies.assignedMemberId,
    })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);

  if (!row) {
    throw new Error("Company not found.");
  }

  if (member.role === "OWNER" || member.permissions.manageTeamAndSettings) {
    return row;
  }

  const marketAllowed = await isMemberAllowedInMarket(db, member, row.marketId);
  if (!marketAllowed) {
    throw new Error("Forbidden: This lead belongs to a niche outside your access scope.");
  }

  // Callers and Product Marketers cannot access or alter leads assigned to other reps
  if (
    (member.role === "CALLER" || member.role === "PRODUCT_MARKETING") &&
    !member.permissions.approveLeads &&
    row.assignedMemberId !== member.id
  ) {
    throw new Error("Forbidden: You can only view or update leads assigned to you.");
  }

  return row;
}

/** Strips sensitive `inviteToken` (and optionally peer emails) before sending TeamMember objects to browser RSC/JSON. */
export function sanitizeMemberForClient(
  member: TeamMember,
  options: { includeInviteToken?: boolean; includeEmail?: boolean } = {}
): TeamMember {
  const out: TeamMember = {
    ...member,
    email: options.includeEmail === false ? "" : member.email,
  };
  if (!options.includeInviteToken) {
    delete out.inviteToken;
  }
  return out;
}

/** Safe allowlist of non-secret general settings exposed to Settings UI. */
const SAFE_GENERAL_SETTING_KEYS = [
  "actor_name",
  "save_raw_snapshots",
  "snapshot_retention_days",
  "dedupe_phone_hard",
  "review_sla_hours",
  "default_sheet_target",
  "stale_days",
  "dry_run_default",
  "auto_approval_enabled",
] as const;

export function sanitizeSettingsForClient(
  allSettings: Record<string, unknown>
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const key of SAFE_GENERAL_SETTING_KEYS) {
    if (key in allSettings) {
      safe[key] = allSettings[key];
    }
  }
  return safe;
}

export function sanitizeDialerConfigForClient(cfg: DialerConfig): DialerConfig {
  return {
    ...cfg,
    apiKey: "",
  };
}

export function sanitizeCalendlyConfigForClient(cfg: CalendlyConfig): CalendlyConfig {
  return {
    ...cfg,
    personalAccessToken: "",
    webhookSigningKey: "",
  };
}

export function safeCompareSecret(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = (a || "").trim();
  const right = (b || "").trim();
  if (!left || !right) return false;
  const bufA = Buffer.from(left, "utf8");
  const bufB = Buffer.from(right, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Prevents spreadsheet formula injection (`=CMD`, `+`, `-`, `@`) in CSV exports. */
export function escapeCsvCellSafe(val: unknown): string {
  if (val === null || val === undefined) return '""';
  let str = String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}
