"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/server/db/client";
import { getActiveContext } from "@/server/repo/markets";
import { isMemberAllowedInMarket, requirePermission } from "@/server/auth-guards";
import {
  createOrLinkNicheCampaign,
  dismissHotReplyOrMarkDnc,
  enrollVerifiedMarketLeads,
  sendHumanHotReply,
  syncInstantlyWorkspaceState,
  toggleEmailCampaignStatus,
} from "@/server/repo/email-automation";

export async function linkOrCreateCampaignAction(input: {
  name: string;
  instantlyCampaignId?: string;
  offerAngle?: string;
  leadMagnet?: string;
  dailyLimit?: number;
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "emailAutomation"]);
    const { market } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false as const, error: "Forbidden: Market access denied" };
    }

    if (!input.name.trim() && !input.instantlyCampaignId?.trim()) {
      return { ok: false as const, error: "Enter a campaign name or select an existing Instantly campaign." };
    }

    const campaign = await createOrLinkNicheCampaign(db, {
      marketId: market.id,
      name: input.name.trim() || `${market.name} Outbound`,
      instantlyCampaignId: input.instantlyCampaignId,
      offerAngle: input.offerAngle,
      leadMagnet: input.leadMagnet,
      dailyLimit: input.dailyLimit,
      actor: activeMember.name || "Workspace Owner",
    });

    revalidatePath("/email");
    return { ok: true as const, campaign };
  } catch (err: any) {
    return { ok: false as const, error: err?.message || "Failed to save campaign" };
  }
}

export async function toggleCampaignStatusAction(input: {
  campaignId: string;
  targetState: "ACTIVE" | "PAUSED";
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "emailAutomation"]);
    const { market } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false, error: "Forbidden: Market access denied" };
    }

    const campaign = await toggleEmailCampaignStatus(db, {
      campaignId: input.campaignId,
      marketId: market.id,
      targetState: input.targetState,
      actor: activeMember.name || "Workspace Owner",
    });

    revalidatePath("/email");
    return { ok: true, campaign };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Failed to update campaign status" };
  }
}

export async function enrollMarketLeadsAction(input: { campaignId: string; limit?: number }) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "emailAutomation"]);
    const { market } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false as const, error: "Forbidden: Market access denied" };
    }

    const result = await enrollVerifiedMarketLeads(db, {
      marketId: market.id,
      campaignId: input.campaignId,
      actor: activeMember.name || "Workspace Owner",
      limit: input.limit ?? 50,
    });

    revalidatePath("/email");
    revalidatePath("/caller");
    return { ok: true as const, ...result };
  } catch (err: any) {
    return { ok: false as const, error: err?.message || "Failed to enroll verified leads" };
  }
}

export async function syncInstantlyNowAction() {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "emailAutomation"]);
    const { market } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false as const, error: "Forbidden: Market access denied" };
    }

    const summary = await syncInstantlyWorkspaceState(db, {
      marketId: market.id,
      actor: activeMember.name || "Workspace Owner",
    });

    revalidatePath("/email");
    revalidatePath("/caller");
    return { ok: true as const, ...summary };
  } catch (err: any) {
    return { ok: false as const, error: err?.message || "Instantly sync failed" };
  }
}

export async function sendHumanReplyAction(input: { enrollmentId: string; replyText: string }) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "emailAutomation"]);
    const { market } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false, error: "Forbidden: Market access denied" };
    }

    await sendHumanHotReply(db, {
      enrollmentId: input.enrollmentId,
      marketId: market.id,
      replyText: input.replyText,
      actor: activeMember.name || "Workspace Owner",
    });

    revalidatePath("/email");
    revalidatePath("/caller");
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Failed to send human reply" };
  }
}

export async function handleHotReplyDispositionAction(input: {
  enrollmentId: string;
  mode: "resolve" | "dnc";
}) {
  try {
    const db = await getDb();
    const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "emailAutomation"]);
    const { market } = await getActiveContext(db);
    if (!(await isMemberAllowedInMarket(db, activeMember, market.id))) {
      return { ok: false, error: "Forbidden: Market access denied" };
    }

    await dismissHotReplyOrMarkDnc(db, {
      enrollmentId: input.enrollmentId,
      marketId: market.id,
      mode: input.mode,
      actor: activeMember.name || "Workspace Owner",
    });

    revalidatePath("/email");
    revalidatePath("/exclusions");
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Failed to update reply status" };
  }
}
