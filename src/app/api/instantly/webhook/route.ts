import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { and, eq, ilike, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { emailActivities, emailCampaigns, emailSequenceEnrollments, exclusions } from "@/server/db/schema";
import { safeCompareSecret } from "@/server/auth-guards";
import { classifyReplySentiment, pauseLeadSequencesByCompanyOrEmail } from "@/server/repo/email-automation";
import { addEmailOrDomainToInstantlyBlocklist, pauseOrRemoveInstantlyLead } from "@/server/integrations/instantly";

export const dynamic = "force-dynamic";

/**
 * POST /api/instantly/webhook
 * Ready for Instantly Hypergrowth webhook events (`reply_received`, `email_bounced`,
 * `lead_unsubscribed`, `email_opened`, `email_link_clicked`). Fails closed if secret is unset.
 */
export async function POST(req: NextRequest) {
  try {
    const signingSecret = (process.env.INSTANTLY_WEBHOOK_SECRET || "").trim();
    if (!signingSecret) {
      return NextResponse.json(
        { ok: false, error: "INSTANTLY_WEBHOOK_SECRET is not configured." },
        { status: 401 }
      );
    }

    const authHeader = req.headers.get("authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const providedSecret =
      req.headers.get("x-webhook-secret") ||
      req.nextUrl.searchParams.get("secret") ||
      bearer ||
      "";

    if (!safeCompareSecret(providedSecret, signingSecret)) {
      return NextResponse.json({ ok: false, error: "Unauthorized webhook signature." }, { status: 401 });
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
    }

    const eventType = String(body.event_type || body.event || "").toLowerCase();
    const leadEmail = String(body.lead_email || body.email || "").trim().toLowerCase();
    const campaignId = body.campaign_id ? String(body.campaign_id) : null;
    if (!leadEmail || !leadEmail.includes("@")) {
      return NextResponse.json({ ok: true, ignored: true, reason: "Missing lead_email" });
    }

    const db = await getDb();
    const rows = await db
      .select()
      .from(emailSequenceEnrollments)
      .where(
        campaignId
          ? and(
              ilike(emailSequenceEnrollments.recipientEmail, leadEmail),
              eq(emailSequenceEnrollments.instantlyCampaignId, campaignId)
            )
          : ilike(emailSequenceEnrollments.recipientEmail, leadEmail)
      )
      .limit(5);

    const enr = rows[0] || null;
    if (!enr) {
      return NextResponse.json({ ok: true, ignored: true, reason: "Enrollment not tracked locally" });
    }

    const now = new Date();
    if (eventType === "email_opened" || eventType === "email_link_clicked") {
      const nextOpens = enr.openCount + (eventType === "email_opened" ? 1 : 0);
      const nextClicks = enr.clickCount + (eventType === "email_link_clicked" ? 1 : 0);
      const isHotBoosted = nextOpens + nextClicks >= 2;
      await db
        .update(emailSequenceEnrollments)
        .set({
          openCount: nextOpens,
          clickCount: nextClicks,
          isHotBoosted,
          lastEventAt: now,
          updatedAt: now,
        })
        .where(eq(emailSequenceEnrollments.id, enr.id));
    } else if (eventType === "email_bounced") {
      await db
        .update(emailSequenceEnrollments)
        .set({
          status: "BOUNCED",
          pausedAt: now,
          pauseReason: "Webhook: email bounced",
          replySentiment: "BOUNCE",
          lastEventAt: now,
          updatedAt: now,
        })
        .where(eq(emailSequenceEnrollments.id, enr.id));
    } else if (eventType === "lead_unsubscribed") {
      await pauseLeadSequencesByCompanyOrEmail(db, {
        companyId: enr.companyId,
        email: leadEmail,
        reason: "dnc",
        note: "Webhook: prospect unsubscribed",
        actor: "Instantly Webhook",
      });
      await db.insert(exclusions).values({ kind: "email", value: leadEmail, reason: "Instantly unsubscribe webhook" }).onConflictDoNothing();
      await addEmailOrDomainToInstantlyBlocklist(leadEmail).catch(() => false);
    } else if (eventType === "reply_received" || eventType === "auto_reply_received") {
      const replyText = String(body.reply_text || body.text || "").trim();
      const sentiment = classifyReplySentiment(replyText, {
        isAutoReply: eventType === "auto_reply_received",
      });
      const isHot = sentiment === "POSITIVE" || sentiment === "QUESTION";
      const isUnsub = sentiment === "UNSUBSCRIBE";

      await pauseOrRemoveInstantlyLead({
        instantlyLeadId: enr.instantlyLeadId,
        campaignId: enr.instantlyCampaignId,
        email: leadEmail,
        reason: isUnsub ? "dnc" : "replied",
      }).catch(() => false);

      await db
        .update(emailSequenceEnrollments)
        .set({
          status: isUnsub ? "UNSUBSCRIBED" : "PAUSED_REPLIED",
          pausedAt: now,
          pauseReason: `Auto-paused on webhook reply (${sentiment})`,
          replySentiment: sentiment,
          replyPreview: replyText.slice(0, 1000),
          replyEmailId: body.email_id ? String(body.email_id) : enr.replyEmailId,
          replyAccount: body.eaccount ? String(body.eaccount) : enr.replyAccount,
          replySubject: body.subject ? String(body.subject) : enr.replySubject,
          needsOwnerReply: isHot,
          lastEventAt: now,
          updatedAt: now,
        })
        .where(eq(emailSequenceEnrollments.id, enr.id));

      if (body.email_id) {
        const [exists] = await db
          .select({ id: emailActivities.id })
          .from(emailActivities)
          .where(eq(emailActivities.instantlyEmailId, String(body.email_id)))
          .limit(1);
        if (!exists) {
          await db.insert(emailActivities).values({
            companyId: enr.companyId,
            contactId: enr.contactId,
            campaignId: enr.campaignId,
            enrollmentId: enr.id,
            instantlyEmailId: String(body.email_id),
            recipientEmail: leadEmail,
            recipientName: enr.recipientName,
            subject: String(body.subject || "(Reply)"),
            bodyText: replyText || "[Reply received]",
            replyText,
            repliedAt: now,
            sentAt: now,
            actor: "Instantly Webhook",
            status: "REPLIED",
            direction: "INBOUND",
            sentiment,
          });
        }
      }

      if (isHot) {
        await db
          .update(emailCampaigns)
          .set({ positiveReplyCount: sql`${emailCampaigns.positiveReplyCount} + 1`, updatedAt: now })
          .where(eq(emailCampaigns.id, enr.campaignId));
      }
    }

    try {
      revalidatePath("/email");
      revalidatePath("/caller");
      revalidatePath("/analytics");
    } catch {}

    return NextResponse.json({ ok: true, eventType, enrollmentId: enr.id });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Webhook processing failed" },
      { status: 500 }
    );
  }
}
