"use server";

import { revalidatePath } from "next/cache";
import { getDb, type Db } from "@/server/db/client";
import { recordCallFeedback, updateCompanyDealStage, type CallFeedbackInput } from "@/server/repo/caller";
import { getSetting, setSetting, getActor, getDialerConfig, getCalendlyConfig } from "@/server/repo/settings";
import { getActiveTeamMember } from "@/server/repo/team";
import { DEFAULT_DIALER_CONFIG, type DialerConfig } from "@/server/domain/dialer";
import {
  DEFAULT_CALENDLY_CONFIG,
  fetchCalendlyEventDetails,
  type CalendlyConfig,
} from "@/server/domain/calendly";
import {
  isMemberAllowedInMarket,
  requireAuthenticatedMember,
  requireCompanyAccess,
  requireOwnerOrManager,
  requirePermission,
} from "@/server/auth-guards";
import { assertSafeExternalHttpUrl, isSafeExternalHttpUrl } from "@/server/domain/url-safety";
import { companies, meetings } from "@/server/db/schema";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  DEFAULT_CALLER_SHIFT_CONFIG,
  DEFAULT_CALLER_SHIFT_RULE,
  resolveCallerShiftRule,
  type CallerShiftConfig,
  type CallerShiftRule,
} from "@/server/domain/focus-queue";
import { audit } from "@/server/repo/audit";
import {
  sendAndLogProspectEmail,
  getEmailActivitiesForCompany,
} from "@/server/repo/email-activities";
import {
  bookDiscoveryMeeting,
  updateMeetingOutcome,
  getMeetingsForCompany,
} from "@/server/repo/meetings";
import type {
  MeetingPlatform,
  MeetingStatus,
  MeetingOutcome,
  DealStage,
} from "@/server/db/schema";

async function resolveCallerActor(db: Db, explicitActor?: string | null): Promise<string> {
  const trimmed = (explicitActor || "").trim();
  const isGeneric =
    !trimmed ||
    trimmed === "Caller Workspace" ||
    trimmed === "Workspace Operator" ||
    trimmed === "Sales Caller";
  try {
    const { activeMember } = await getActiveTeamMember(db);
    if (isGeneric && activeMember?.name) {
      return activeMember.name;
    }
    return trimmed || activeMember?.name || (await getActor(db));
  } catch {
    return trimmed || (await getActor(db));
  }
}

function revalidateCrmAndAnalytics(companyId?: string) {
  revalidatePath("/caller");
  revalidatePath("/leads");
  revalidatePath("/analytics");
  revalidatePath("/exclusions");
  revalidatePath("/admin/monitor");
  if (companyId) {
    revalidatePath(`/company/${companyId}`);
  }
}

export async function logCallFeedbackAction(input: CallFeedbackInput) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db, input.actor);
    const result = await recordCallFeedback(db, {
      ...input,
      actor,
    });

    revalidateCrmAndAnalytics(input.companyId);

    return {
      success: true,
      nextStatus: result.nextStatus,
      updatedNotes: result.updatedNotes,
      nextFollowUp: result.nextFollowUp,
      updatedAt: result.updatedAt,
      autoRescheduleReason: result.autoRescheduleReason ?? null,
      duplicate: Boolean(result.duplicate),
    };
  } catch (error: any) {
    console.error("Failed to record call feedback:", error);
    return { success: false, error: error.message || "Failed to record call feedback" };
  }
}

async function getDialerConfigServer(): Promise<DialerConfig> {
  const db = await getDb();
  return getDialerConfig(db);
}

export async function saveDialerConfigAction(input: Partial<DialerConfig>) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const current = await getDialerConfigServer();
    const nextWebhookUrl = (input.webhookUrl ?? current.webhookUrl).trim();
    if (nextWebhookUrl) {
      assertSafeExternalHttpUrl(nextWebhookUrl, "Dialer Webhook URL");
    }
    const nextApiKey =
      input.apiKey && input.apiKey.trim() ? input.apiKey.trim() : current.apiKey;
    const updated: DialerConfig = {
      ...current,
      ...input,
      platformName: (input.platformName ?? current.platformName).trim() || "External Dialer",
      launchUrlTemplate:
        (input.launchUrlTemplate ?? current.launchUrlTemplate).trim() || "tel:{phone}",
      webhookUrl: nextWebhookUrl,
      apiKey: nextApiKey,
      defaultCampaign: (input.defaultCampaign ?? current.defaultCampaign).trim() || "Outbound Leads",
    };

    await setSetting(db, "dialer_config", updated, actor);
    revalidatePath("/", "layout");
    return { ok: true, config: { ...updated, apiKey: "" } };
  } catch (err: any) {
    return { ok: false, error: err.message || "Could not save dialer settings" };
  }
}

export interface DialerLeadPayload {
  id: string;
  name: string;
  contactName?: string | null;
  contactTitle?: string | null;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  state?: string | null;
  website?: string | null;
  niche?: string | null;
  icpScore?: number | null;
  notes?: string | null;
}

export async function pushLeadsToDialerAction(leads: DialerLeadPayload[]) {
  try {
    const db = await getDb();
    await requirePermission(db, ["exportAndSync", "approveLeads", "manageTeamAndSettings"]);
    const actor = await getActor(db);
    const config = await getDialerConfigServer();

    if (!leads.length) {
      return { ok: false, error: "No leads selected to send to dialer." };
    }

    const payload = {
      source: "Astraventa CRM",
      platform: config.platformName,
      campaign: config.defaultCampaign,
      sentBy: actor,
      sentAt: new Date().toISOString(),
      count: leads.length,
      leads: leads.map((l) => ({
        leadId: l.id,
        companyName: l.name,
        contactName: l.contactName || "Owner / Manager",
        contactTitle: l.contactTitle || "Decision Maker",
        phone: l.phone || "",
        email: l.email || "",
        city: l.city || "",
        state: l.state || "",
        website: l.website || "",
        niche: l.niche || "",
        score: l.icpScore ?? null,
        notes: l.notes || "",
      })),
    };

    let remoteDelivered = false;
    if (config.webhookUrl && isSafeExternalHttpUrl(config.webhookUrl)) {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (config.apiKey) {
        headers["Authorization"] = `Bearer ${config.apiKey}`;
        headers["X-Dialer-Api-Key"] = config.apiKey;
      }

      try {
        const res = await fetch(config.webhookUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        remoteDelivered = res.ok;
      } catch {
        remoteDelivered = false;
      }
    }

    await audit(db, {
      actor,
      action: "dialer.leads_dispatched",
      entityType: "dialer_sync",
      entityId: config.platformName,
      details: {
        platform: config.platformName,
        campaign: config.defaultCampaign,
        count: leads.length,
        remoteWebhookConfigured: Boolean(config.webhookUrl),
        remoteDelivered,
        leadIds: leads.slice(0, 20).map((l) => l.id),
      },
    });

    revalidatePath("/caller");
    revalidatePath("/");

    return {
      ok: true,
      count: leads.length,
      platformName: config.platformName,
      campaign: config.defaultCampaign,
      remoteDelivered,
      webhookConfigured: Boolean(config.webhookUrl),
    };
  } catch (err: any) {
    return { ok: false, error: err.message || "Could not send leads to dialer" };
  }
}

export async function assignLeadAction(input: {
  companyId: string;
  memberId: string | null;
  memberName: string | null;
}) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await resolveCallerActor(db);
    const { assignLeadToMember } = await import("@/server/repo/caller");
    await assignLeadToMember(db, input.companyId, input.memberId, input.memberName, actor);
    revalidateCrmAndAnalytics(input.companyId);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to assign lead" };
  }
}

export async function assignSelectedLeadsAction(input: {
  companyIds: string[];
  memberId: string | null;
  memberName: string | null;
}) {
  try {
    const ids = Array.from(new Set((input.companyIds || []).filter(Boolean))).slice(0, 1000);
    if (ids.length === 0) return { ok: false, error: "No leads selected" };
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await resolveCallerActor(db);
    const { assignLeadToMember } = await import("@/server/repo/caller");
    let assignedCount = 0;
    for (const id of ids) {
      await assignLeadToMember(db, id, input.memberId, input.memberName, actor);
      assignedCount++;
    }
    revalidatePath("/caller");
    revalidatePath("/leads");
    revalidatePath("/");
    return { ok: true, assignedCount };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to assign selected leads" };
  }
}

export async function autoDistributeLeadsAction(input: { marketId: string }) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await resolveCallerActor(db);
    const { listTeamMembers } = await import("@/server/repo/team");
    const { listMarkets } = await import("@/server/repo/markets");
    const { autoDistributeLeads } = await import("@/server/repo/caller");
    const [allMembers, allMarkets] = await Promise.all([
      listTeamMembers(db),
      listMarkets(db),
    ]);
    const targetMarket = allMarkets.find((m) => m.id === input.marketId);
    const isProductMarketingMarket = Boolean(
      targetMarket &&
        (targetMarket.key === "product_marketing" ||
          targetMarket.category === "product_marketing" ||
          targetMarket.name.toLowerCase().includes("product marketing"))
    );

    const isEligibleForMarket = (m: (typeof allMembers)[number]) => {
      if (m.status === "SUSPENDED" || m.role === "VIEWER") return false;
      if (m.nicheScope === "SELECTED" && Array.isArray(m.allowedNicheIds) && m.allowedNicheIds.length > 0) {
        const matchesId = m.allowedNicheIds.includes(input.marketId);
        const matchesKey = targetMarket ? m.allowedNicheIds.includes(targetMarket.key) : false;
        if (!matchesId && !matchesKey) return false;
      }
      return true;
    };

    // Strict role & niche isolation:
    // - Product Marketing market distributes ONLY to PRODUCT_MARKETING reps (never to cold callers)
    // - Cold Calling niches (Real Estate, HVAC, etc.) distribute ONLY to CALLER reps scoped to that niche
    const targetPool = isProductMarketingMarket
      ? allMembers.filter((m) => m.role === "PRODUCT_MARKETING" && isEligibleForMarket(m))
      : allMembers.filter((m) => m.role === "CALLER" && isEligibleForMarket(m));

    const activeMembers = targetPool.map((m) => ({ id: m.id, name: m.name }));

    if (activeMembers.length === 0) {
      return {
        ok: false,
        error: isProductMarketingMarket
          ? "No active Product Marketing members are assigned to this workspace. Check Team & Settings."
          : "No active Callers are scoped to this niche. Assign callers to this niche in Team & Settings first.",
      };
    }

    const res = await autoDistributeLeads(db, input.marketId, activeMembers, actor);
    revalidateCrmAndAnalytics();
    return { ok: true, distributedCount: res.distributedCount, membersCount: activeMembers.length };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to distribute leads" };
  }
}

export async function updateLeadCrmDetailsAction(
  input: import("@/server/repo/caller").UpdateLeadCrmInput
) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "editContacts");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db);
    const { updateLeadCrmDetails } = await import("@/server/repo/caller");
    const res = await updateLeadCrmDetails(db, input, actor);
    revalidateCrmAndAnalytics(input.companyId);
    return { ok: true, updatedNotes: res.updatedNotes, nextStatus: res.nextStatus };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update lead details" };
  }
}

export async function updateLeadStatusQuickAction(input: {
  companyId: string;
  status: import("@/server/domain/lifecycle").LifecycleStatus;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db);
    const { updateLeadStatusQuick } = await import("@/server/repo/caller");
    const res = await updateLeadStatusQuick(db, input.companyId, input.status, actor);
    revalidateCrmAndAnalytics(input.companyId);
    return { ok: true, updatedNotes: res.updatedNotes, nextStatus: res.nextStatus };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update status" };
  }
}

export async function updateLeadFollowUpAction(input: {
  companyId: string;
  followUpDate: string | null;
  note?: string | null;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db);
    const { updateLeadFollowUp } = await import("@/server/repo/caller");
    const res = await updateLeadFollowUp(
      db,
      input.companyId,
      input.followUpDate,
      input.note,
      actor
    );
    revalidateCrmAndAnalytics(input.companyId);
    return { ok: true, updatedNotes: res.updatedNotes, nextFollowUp: res.nextFollowUp };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update follow-up" };
  }
}

export async function resetLeadCallStatusAction(input: {
  companyId: string;
  newPhone?: string | null;
  clearFollowUp?: boolean;
  reason?: string | null;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db);
    const { resetLeadCallStatus } = await import("@/server/repo/caller");
    const res = await resetLeadCallStatus(db, {
      ...input,
      actor,
    });
    revalidateCrmAndAnalytics(input.companyId);
    return {
      ok: true as const,
      updatedNotes: res.updatedNotes,
      nextStatus: res.nextStatus,
      phoneDisplay: res.phoneDisplay,
    };
  } catch (err: any) {
    return {
      ok: false as const,
      error: err.message || "Failed to reset lead outcome",
      updatedNotes: undefined,
      nextStatus: undefined,
      phoneDisplay: undefined,
    };
  }
}

export async function deleteCallLogEntryAction(input: {
  companyId: string;
  logIndex: number;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db);
    const { deleteCallLogEntry } = await import("@/server/repo/caller");
    const res = await deleteCallLogEntry(db, input.companyId, input.logIndex, actor);
    revalidateCrmAndAnalytics(input.companyId);
    return {
      ok: true as const,
      updatedNotes: res.updatedNotes,
      nextStatus: res.nextStatus,
    };
  } catch (err: any) {
    return {
      ok: false as const,
      error: err.message || "Failed to delete call log entry",
      updatedNotes: undefined,
      nextStatus: undefined,
    };
  }
}

export async function createManualCrmLeadAction(
  input: import("@/server/repo/caller").CreateManualCrmLeadInput
) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "editContacts");
    if (input.marketId && !(await isMemberAllowedInMarket(db, activeMember, input.marketId))) {
      return { ok: false, error: "Forbidden: Market access denied" };
    }
    const actor = await resolveCallerActor(db);
    const { createManualCrmLead } = await import("@/server/repo/caller");
    const lead = await createManualCrmLead(db, input, actor);
    revalidateCrmAndAnalytics(lead.companyId);
    return { ok: true, lead };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to create lead" };
  }
}

export async function deleteCrmLeadAction(input: { companyId: string }) {
  try {
    const db = await getDb();
    const { activeMember } = await getActiveTeamMember(db);
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions?.manageTeamAndSettings);
    if (!isOwnerOrManager) {
      return { ok: false, error: "Unauthorized: Only workspace owners and managers can delete leads." };
    }
    const actor = activeMember.name || (await getActor(db));
    const { deleteCrmLead } = await import("@/server/repo/caller");
    await deleteCrmLead(db, input.companyId, actor);
    revalidateCrmAndAnalytics(input.companyId);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to remove lead" };
  }
}

export async function updateLeadSmartFieldAction(input: {
  companyId: string;
  fieldKey: string;
  value: string;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db);
    const { updateLeadSmartField } = await import("@/server/repo/caller");
    const res = await updateLeadSmartField(
      db,
      input.companyId,
      input.fieldKey,
      input.value,
      actor
    );
    revalidateCrmAndAnalytics(input.companyId);
    return { ok: true, nextStatus: res.nextStatus, updatedNotes: res.updatedNotes };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to update field" };
  }
}

export async function addCustomCrmColumnAction(input: {
  marketId: string;
  label: string;
  options: string[];
}) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const { addCustomCrmColumn } = await import("@/server/repo/caller");
    const columns = await addCustomCrmColumn(
      db,
      input.marketId,
      input.label,
      input.options,
      actor
    );
    revalidatePath("/caller");
    return { ok: true, columns };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to add custom column" };
  }
}

export async function deleteCustomCrmColumnAction(input: {
  marketId: string;
  columnKey: string;
}) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const { deleteCustomCrmColumn } = await import("@/server/repo/caller");
    const columns = await deleteCustomCrmColumn(db, input.marketId, input.columnKey, actor);
    revalidatePath("/caller");
    return { ok: true, columns };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to delete custom column" };
  }
}

export async function assignBulkLeadsToCallerAction(input: {
  marketId: string;
  memberId: string | null;
  memberName: string | null;
  count?: number;
  onlyUnassigned?: boolean;
}) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const { assignBulkLeadsToCaller } = await import("@/server/repo/caller");
    const res = await assignBulkLeadsToCaller(db, {
      ...input,
      actor,
    });
    revalidatePath("/caller");
    revalidatePath("/discover");
    revalidatePath("/");
    return { ok: true, assignedCount: res.assignedCount };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to bulk assign leads" };
  }
}

export async function unassignCallerLeadsAction(input: {
  marketId: string;
  memberId: string;
}) {
  try {
    const db = await getDb();
    await requireOwnerOrManager(db);
    const actor = await getActor(db);
    const { unassignCallerLeads } = await import("@/server/repo/caller");
    const res = await unassignCallerLeads(db, {
      ...input,
      actor,
    });
    revalidatePath("/caller");
    revalidatePath("/leads");
    revalidatePath("/approved");
    revalidatePath("/");
    return { ok: true, unassignedCount: res.unassignedCount };
  } catch (err: any) {
    return { ok: false, error: err.message || "Failed to unassign leads" };
  }
}

async function getCallerShiftConfigServer(): Promise<CallerShiftConfig> {
  const db = await getDb();
  const saved = await getSetting<Partial<CallerShiftConfig>>(db, "caller_shift_config");
  return {
    defaultRule: {
      ...DEFAULT_CALLER_SHIFT_RULE,
      ...(saved?.defaultRule || {}),
    },
    callerOverrides: {
      ...(saved?.callerOverrides || {}),
    },
    updatedAt: saved?.updatedAt,
    updatedBy: saved?.updatedBy,
  };
}

export async function saveCallerShiftConfigAction(input: {
  targetCallerId?: string | "ALL";
  ruleUpdate: Partial<CallerShiftRule>;
  resetOverride?: boolean;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await getActiveTeamMember(db);
    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions?.manageTeamAndSettings);
    if (!isOwnerOrManager) {
      return {
        ok: false as const,
        error: "Unauthorized: Only workspace owners and managers can configure shift rules.",
      };
    }

    const actor = activeMember.name || (await resolveCallerActor(db));
    const current = await getCallerShiftConfigServer();
    const targetId = (input.targetCallerId || "ALL").trim();

    let nextConfig: CallerShiftConfig;
    if (!targetId || targetId === "ALL") {
      const mergedDefault = resolveCallerShiftRule(
        {
          defaultRule: {
            ...current.defaultRule,
            ...input.ruleUpdate,
          },
          callerOverrides: {},
        },
        null
      );
      nextConfig = {
        defaultRule: mergedDefault,
        callerOverrides: { ...current.callerOverrides },
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
    } else if (input.resetOverride) {
      const nextOverrides = { ...current.callerOverrides };
      delete nextOverrides[targetId];
      nextConfig = {
        defaultRule: current.defaultRule,
        callerOverrides: nextOverrides,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
    } else {
      const existingOverride = current.callerOverrides[targetId] || {};
      const resolvedOverride = resolveCallerShiftRule(
        {
          defaultRule: current.defaultRule,
          callerOverrides: {
            [targetId]: {
              ...existingOverride,
              ...input.ruleUpdate,
            },
          },
        },
        targetId
      );
      nextConfig = {
        defaultRule: current.defaultRule,
        callerOverrides: {
          ...current.callerOverrides,
          [targetId]: resolvedOverride,
        },
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
    }

    await setSetting(db, "caller_shift_config", nextConfig, actor);
    revalidatePath("/caller");
    return { ok: true as const, config: nextConfig };
  } catch (err: any) {
    return {
      ok: false as const,
      error: err.message || "Could not save shift sequence config",
    };
  }
}

export async function sendProspectEmailAction(input: {
  companyId: string;
  contactId?: string | null;
  recipientEmail: string;
  recipientName?: string | null;
  templateKey?: string | null;
  subject: string;
  bodyText: string;
  actor?: string | null;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db, input.actor);
    const result = await sendAndLogProspectEmail(db, {
      ...input,
      actor,
    });

    revalidateCrmAndAnalytics(input.companyId);
    revalidatePath("/admin/monitor");

    return {
      success: true,
      emailActivityId: result.emailActivityId,
      followUpDate: result.followUpDate,
      updatedNotes: result.updatedNotes,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to send email to prospect",
    };
  }
}

export async function getCompanyEmailsAction(companyId: string) {
  try {
    const db = await getDb();
    const { activeMember } = await requireAuthenticatedMember(db);
    await requireCompanyAccess(db, companyId, activeMember);
    const emails = await getEmailActivitiesForCompany(db, companyId);
    return { success: true, emails };
  } catch (err: any) {
    return { success: false, emails: [], error: err.message };
  }
}

export async function bookDiscoveryMeetingAction(input: {
  companyId: string;
  meetingAt: string;
  platform?: MeetingPlatform;
  meetingUrl?: string | null;
  attendeeName?: string | null;
  attendeeEmail?: string | null;
  bookedBy?: string | null;
  prepNotes?: string | null;
  sendConfirmationEmail?: boolean;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    if (input.meetingUrl && input.meetingUrl.trim()) {
      assertSafeExternalHttpUrl(input.meetingUrl, "Meeting URL");
    }
    const actor = await resolveCallerActor(db, input.bookedBy);
    const result = await bookDiscoveryMeeting(db, {
      ...input,
      bookedBy: actor,
    });

    revalidateCrmAndAnalytics(input.companyId);
    revalidatePath("/admin/monitor");

    return {
      success: true,
      meetingId: result.meetingId,
      meetingAt: result.meetingAt.toISOString(),
      followUpDate: result.followUpDate,
      updatedNotes: result.updatedNotes,
      confirmationEmailSent: result.confirmationEmailSent,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to book discovery meeting",
    };
  }
}

export async function updateMeetingOutcomeAction(input: {
  meetingId: string;
  status: MeetingStatus;
  outcome?: MeetingOutcome | null;
  outcomeNotes?: string | null;
  actor?: string | null;
  newMeetingAt?: string | null;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    const [mtg] = await db
      .select({ companyId: meetings.companyId })
      .from(meetings)
      .where(eq(meetings.id, input.meetingId))
      .limit(1);
    if (!mtg) {
      return { success: false, error: "Meeting not found" };
    }
    await requireCompanyAccess(db, mtg.companyId, activeMember);
    const actor = await resolveCallerActor(db, input.actor);
    const result = await updateMeetingOutcome(db, {
      ...input,
      actor,
    });

    revalidatePath("/caller");
    revalidatePath("/admin/monitor");
    revalidatePath("/analytics");

    return {
      success: true,
      status: result.status,
      updatedFollowUp: result.updatedFollowUp?.toISOString() || null,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to update meeting outcome",
    };
  }
}

export async function getCompanyMeetingsAction(companyId: string) {
  try {
    const db = await getDb();
    const { activeMember } = await requireAuthenticatedMember(db);
    await requireCompanyAccess(db, companyId, activeMember);
    const rows = await getMeetingsForCompany(db, companyId);
    return { success: true, meetings: rows };
  } catch (err: any) {
    return { success: false, meetings: [], error: err.message };
  }
}

async function getCalendlyConfigServer(): Promise<CalendlyConfig> {
  const db = await getDb();
  return getCalendlyConfig(db);
}

export async function bookCalendlyScheduledMeetingAction(input: {
  companyId: string;
  calendlyEventUri?: string | null;
  calendlyInviteeUri?: string | null;
  fallbackMeetingAt?: string | null;
  fallbackMeetingUrl: string;
  attendeeName?: string | null;
  attendeeEmail?: string | null;
  bookedBy?: string | null;
  prepNotes?: string | null;
  sendConfirmationEmail?: boolean;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    assertSafeExternalHttpUrl(input.fallbackMeetingUrl, "Meeting URL");
    const actor = await resolveCallerActor(db, input.bookedBy);
    const cfg = await getCalendlyConfigServer();

    const details = await fetchCalendlyEventDetails(
      cfg.personalAccessToken,
      input.calendlyEventUri,
      input.calendlyInviteeUri
    );

    const resolvedDate =
      details.startTimeIso ||
      input.fallbackMeetingAt ||
      new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const resolvedUrl =
      details.joinUrl ||
      input.calendlyEventUri ||
      input.fallbackMeetingUrl;

    const result = await bookDiscoveryMeeting(db, {
      companyId: input.companyId,
      meetingAt: resolvedDate,
      platform: "CALENDLY",
      meetingUrl: resolvedUrl,
      attendeeName: details.inviteeName || input.attendeeName || null,
      attendeeEmail: details.inviteeEmail || input.attendeeEmail || null,
      bookedBy: actor,
      prepNotes: input.prepNotes || null,
      sendConfirmationEmail: input.sendConfirmationEmail,
    });

    revalidateCrmAndAnalytics(input.companyId);
    revalidatePath("/admin/monitor");

    return {
      success: true,
      meetingId: result.meetingId,
      meetingAt: result.meetingAt.toISOString(),
      followUpDate: result.followUpDate,
      updatedNotes: result.updatedNotes,
      confirmationEmailSent: result.confirmationEmailSent,
      resolvedUrl,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to record Calendly booking",
    };
  }
}

/**
 * Handles No-Show recovery for both structured meetings rows AND legacy leads marked MEETING_BOOKED
 * without a meeting record, pushing them back into active Follow-Up / Nurture so no lead is lost.
 */
export async function markLeadNoShowRecoveryAction(input: {
  companyId: string;
  meetingId?: string | null;
  followUpAt?: string | null;
  notes?: string | null;
  actor?: string | null;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, "callerWorkbench");
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db, input.actor);
    const existingMeetings = input.meetingId
      ? [{ id: input.meetingId }]
      : await db
          .select({ id: meetings.id })
          .from(meetings)
          .where(
            and(
              eq(meetings.companyId, input.companyId),
              inArray(meetings.status, ["SCHEDULED", "RESCHEDULED"])
            )
          )
          .orderBy(desc(meetings.meetingAt))
          .limit(1);

    if (existingMeetings.length > 0 && existingMeetings[0]?.id) {
      const res = await updateMeetingOutcome(db, {
        meetingId: existingMeetings[0].id,
        status: "NO_SHOW",
        outcomeNotes: input.notes || null,
        actor,
        newMeetingAt: input.followUpAt || null,
      });
      revalidateCrmAndAnalytics(input.companyId);
      revalidatePath("/admin/monitor");
      return {
        success: true,
        status: "NURTURE",
        updatedFollowUp: res.updatedFollowUp?.toISOString() || null,
      };
    }

    // Legacy fallback: lead had MEETING_BOOKED via call outcome without a meetings table row
    const recoveryDate = input.followUpAt
      ? new Date(input.followUpAt)
      : new Date(Date.now() + 4 * 60 * 60 * 1000);
    const safeRecovery = isNaN(recoveryDate.getTime())
      ? new Date(Date.now() + 4 * 60 * 60 * 1000)
      : recoveryDate;

    const { formatFollowUpPkt, CALLER_TIMEZONE } = await import("@/server/domain/call-time");
    const { prependLogEntry } = await import("@/server/repo/caller");
    const [co] = await db
      .select({ id: companies.id, notes: companies.notes })
      .from(companies)
      .where(eq(companies.id, input.companyId))
      .limit(1);
    if (!co) throw new Error("Lead not found");

    const now = new Date();
    const timeStr = now.toLocaleString("en-US", {
      timeZone: CALLER_TIMEZONE,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const fuTag = formatFollowUpPkt(safeRecovery.getTime());
    const logLine = `[${timeStr} • ${actor} (Meeting No-Show)]: Prospect did not show up for meeting. Moved back to follow-up queue (${fuTag}).${
      input.notes?.trim() ? ` • Notes: ${input.notes.trim()}` : ""
    }`;
    const updatedNotes = prependLogEntry(co.notes, logLine, fuTag);

    await db
      .update(companies)
      .set({
        status: "NURTURE",
        nextFollowUpAt: safeRecovery,
        notes: updatedNotes,
        updatedAt: now,
      })
      .where(eq(companies.id, input.companyId));

    await audit(db, {
      actor,
      action: "MEETING_NO_SHOW_RECORDED",
      entityType: "company",
      entityId: input.companyId,
      companyId: input.companyId,
      details: { recoveryDueAt: fuTag, notes: input.notes || null, legacyRecovery: true },
    });

    revalidateCrmAndAnalytics(input.companyId);
    revalidatePath("/admin/monitor");

    return {
      success: true,
      status: "NURTURE",
      updatedFollowUp: fuTag,
      updatedNotes,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to log no-show recovery",
    };
  }
}


export async function updateCompanyDealStageAction(input: {
  companyId: string;
  dealStage: DealStage;
  dealValueUsd?: number | null;
  notes?: string | null;
  actor?: string | null;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "callerWorkbench"]);
    await requireCompanyAccess(db, input.companyId, activeMember);
    const actor = await resolveCallerActor(db, input.actor);
    const result = await updateCompanyDealStage(db, {
      ...input,
      actor,
    });

    revalidatePath("/caller");
    revalidatePath("/pipeline");
    revalidatePath("/analytics");
    revalidatePath(`/company/${input.companyId}`);

    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Failed to update deal stage",
    };
  }
}
