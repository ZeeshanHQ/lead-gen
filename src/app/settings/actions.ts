"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { getDb } from "@/server/db/client";
import { getSetting, setSetting, getActor } from "@/server/repo/settings";
import { requireOwnerOrManager } from "@/server/auth-guards";
import { isSafeExternalHttpUrl } from "@/server/domain/url-safety";
import {
  DEFAULT_CALENDLY_CONFIG,
  normalizeCalendlyUrl,
  type CalendlyConfig,
} from "@/server/domain/calendly";
import { startSession } from "@/server/auth";
import {
  inviteTeamMember,
  updateTeamMemberAccess,
  regenerateInviteToken,
  removeTeamMember,
  switchActiveMember,
  acceptTeamInvite,
  listTeamMembers,
  getActiveTeamMember,
  type InviteMemberInput,
  type UpdateMemberAccessInput,
} from "@/server/repo/team";
import { getActiveContext, switchActiveMarket } from "@/server/repo/markets";
import { ROLE_PRESETS } from "@/server/domain/team";

const EDITABLE_UI_SETTINGS = new Set([
  "actor_name",
  "save_raw_snapshots",
  "snapshot_retention_days",
  "dedupe_phone_hard",
  "review_sla_hours",
  "default_sheet_target",
  "stale_days",
  "dry_run_default",
  "auto_approval_enabled",
  "calendly_config",
  "caller_shift_config",
]);

export async function updateSettingAction(key: string, value: unknown) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    if (!EDITABLE_UI_SETTINGS.has(key)) {
      return { ok: false, error: "Forbidden: Setting key cannot be modified via this endpoint." };
    }
    const actor = await getActor(db);

    let nextValue = value;
    if (key === "calendly_config" && value && typeof value === "object") {
      const existingRaw = await getSetting<Partial<CalendlyConfig>>(db, "calendly_config");
      const existing: CalendlyConfig = {
        ...DEFAULT_CALENDLY_CONFIG,
        ...(existingRaw || {}),
      };
      const incoming = value as Partial<CalendlyConfig>;
      const reUrl = normalizeCalendlyUrl(incoming.realEstateUrl ?? existing.realEstateUrl);
      const pmUrl = normalizeCalendlyUrl(incoming.productMarketingUrl ?? existing.productMarketingUrl);
      const defUrl = normalizeCalendlyUrl(incoming.defaultUrl ?? existing.defaultUrl);

      for (const [label, u] of [
        ["Real Estate Calendly URL", reUrl],
        ["Product Marketing Calendly URL", pmUrl],
        ["Default Calendly URL", defUrl],
      ] as const) {
        if (u && !isSafeExternalHttpUrl(u)) {
          return { ok: false, error: `Invalid ${label}: only public http(s) URLs are allowed.` };
        }
      }

      nextValue = {
        ...existing,
        enabled: incoming.enabled ?? existing.enabled,
        defaultUrl: defUrl || reUrl || existing.defaultUrl,
        realEstateUrl: reUrl,
        productMarketingUrl: pmUrl,
        // Preserve stored server secrets when masked/blank in UI
        personalAccessToken:
          incoming.personalAccessToken && incoming.personalAccessToken.trim()
            ? incoming.personalAccessToken.trim()
            : existing.personalAccessToken,
        webhookSigningKey:
          incoming.webhookSigningKey && incoming.webhookSigningKey.trim()
            ? incoming.webhookSigningKey.trim()
            : existing.webhookSigningKey,
        autoSaveOnSchedule: incoming.autoSaveOnSchedule ?? existing.autoSaveOnSchedule,
      };
    }

    await setSetting(db, key, nextValue, actor);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update setting" };
  }
}

export async function inviteTeamMemberAction(input: InviteMemberInput) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const member = await inviteTeamMember(db, input, actor);

    // Automatically send invitation email
    let emailSent = false;
    let emailError: string | null = null;
    try {
      const emailResult = await sendTeamInviteEmailAction({
        memberId: member.id,
        origin: input.origin,
      });
      emailSent = Boolean(emailResult.directSent);
      if (!emailResult.ok) emailError = emailResult.error || null;
    } catch (e: any) {
      emailError = e.message;
    }

    revalidatePath("/", "layout");
    return { ok: true, member, emailSent, emailError };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to invite team member" };
  }
}

export async function updateTeamMemberAccessAction(
  memberId: string,
  input: UpdateMemberAccessInput
) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const member = await updateTeamMemberAccess(db, memberId, input, actor);
    revalidatePath("/", "layout");
    return { ok: true, member };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update member access" };
  }
}

export async function updateMyProfileAction(input: { name: string; title?: string }) {
  try {
    const db = await getDb();
    const { activeMember } = await getActiveTeamMember(db);
    if (!activeMember || activeMember.id === "guest") {
      return { ok: false, error: "Unauthorized" };
    }
    const isOwner = activeMember.role === "OWNER";
    const member = await updateTeamMemberAccess(
      db,
      activeMember.id,
      {
        name: input.name.trim() || activeMember.name,
        // Lock job title for non-owners so only the Owner's assigned title remains
        title: isOwner ? (input.title?.trim() ?? activeMember.title) : activeMember.title,
      },
      activeMember.name
    );
    revalidatePath("/", "layout");
    return { ok: true, member };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update profile" };
  }
}

export async function regenerateInviteTokenAction(memberId: string) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const { inviteToken } = await regenerateInviteToken(db, memberId, actor);
    revalidatePath("/settings");
    return { ok: true, inviteToken };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to regenerate invite link" };
  }
}

export async function removeTeamMemberAction(
  memberId: string,
  opts?: { unassignLeads?: boolean }
) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    await removeTeamMember(db, memberId, actor, opts);
    revalidatePath("/", "layout");
    revalidatePath("/caller");
    revalidatePath("/discover");
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to remove team member" };
  }
}

export async function switchActiveMemberAction(memberId: string) {
  try {
    const db = await getDb();
    const { activeMember } = await requireOwnerOrManager(db);
    if (activeMember.role !== "OWNER") {
      return { ok: false, error: "Forbidden: Only the Workspace Owner can switch user views." };
    }
    const actor = await getActor(db);
    const member = await switchActiveMember(db, memberId, actor);

    try {
      await startSession(member.id);
      const jar = await cookies();

      // If this member has restricted niche access, ensure active market is within their allowed list
      if (member.nicheScope === "SELECTED" && member.allowedNicheIds.length > 0) {
        const ctx = await getActiveContext(db);
        if (!member.allowedNicheIds.includes(ctx.market.id)) {
          const nextMarket = await switchActiveMarket(db, member.allowedNicheIds[0]!, member.name);
          jar.set("astraventa_market_id", nextMarket.id, {
            path: "/",
            maxAge: 60 * 60 * 24 * 365,
            sameSite: "lax",
          });
        }
      }
    } catch {
      // Safe fallback outside request cookie context
    }

    revalidatePath("/", "layout");
    return { ok: true, member };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to switch active team member" };
  }
}

export async function acceptTeamInviteAction(token: string) {
  try {
    const db = await getDb();
    const member = await acceptTeamInvite(db, token);

    try {
      await startSession(member.id);
      const jar = await cookies();

      if (member.nicheScope === "SELECTED" && member.allowedNicheIds.length > 0) {
        const ctx = await getActiveContext(db);
        if (!member.allowedNicheIds.includes(ctx.market.id)) {
          const nextMarket = await switchActiveMarket(db, member.allowedNicheIds[0]!, member.name);
          jar.set("astraventa_market_id", nextMarket.id, {
            path: "/",
            maxAge: 60 * 60 * 24 * 365,
            sameSite: "lax",
          });
        }
      }
    } catch {
      // Safe fallback outside request cookie context
    }

    revalidatePath("/", "layout");
    return { ok: true, member };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to accept invitation" };
  }
}

export async function sendTeamInviteEmailAction({
  memberId,
  origin,
}: {
  memberId: string;
  origin?: string;
}) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const [allMembers, ctx] = await Promise.all([
      listTeamMembers(db),
      getActiveContext(db),
    ]);
    const member = allMembers.find((m) => m.id === memberId);
    if (!member) {
      return { ok: false, error: "Team member not found" };
    }

    let token = member.inviteToken;
    if (!token) {
      const regenerated = await regenerateInviteToken(db, member.id, actor);
      token = regenerated.inviteToken;
    }

    const hostOrigin = origin || "https://leads.astraventa.com";
    const inviteUrl = `${hostOrigin}/invite/${token}`;

    const roleMeta = ROLE_PRESETS[member.role] || ROLE_PRESETS.VIEWER;
    const nicheScopeLabel =
      member.nicheScope === "ALL"
        ? "All Workspace Niches"
        : `${member.allowedNicheIds.length} Assigned Niches (${ctx.allMarkets
            .filter((m) => member.allowedNicheIds.includes(m.id))
            .map((m) => m.name)
            .join(", ") || "Specific niches"})`;

    const { sendInviteEmail } = await import("@/server/services/email");
    const result = await sendInviteEmail({
      to: member.email,
      recipientName: member.name,
      inviterName: actor || ctx.tenant.name || "Workspace Admin",
      workspaceName: ctx.tenant.name,
      roleLabel: roleMeta.label,
      nicheScopeLabel,
      inviteUrl,
    });

    return {
      ok: true,
      directSent: result.directSent,
      provider: result.provider,
      messageId: result.messageId,
      error: result.error,
      subject: result.subject,
      bodyText: result.bodyText,
      mailtoUrl: result.mailtoUrl,
      member: {
        id: member.id,
        name: member.name,
        email: member.email,
        inviteUrl,
      },
    };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to send email invite" };
  }
}
