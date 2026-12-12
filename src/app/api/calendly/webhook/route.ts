import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { and, desc, eq, ilike, inArray } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { companies, contacts, meetings } from "@/server/db/schema";
import { getSetting } from "@/server/repo/settings";
import {
  DEFAULT_CALENDLY_CONFIG,
  fetchCalendlyEventDetails,
  type CalendlyConfig,
} from "@/server/domain/calendly";
import { bookDiscoveryMeeting, updateMeetingOutcome } from "@/server/repo/meetings";

export const dynamic = "force-dynamic";

/**
 * POST /api/calendly/webhook
 * Receives Calendly v2 webhook events (`invitee.created` / `invitee.canceled`)
 * to keep booked meetings, Zoom/Meet join URLs, and no-show/reschedule follow-ups
 * synced automatically with the CRM.
 */
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json().catch(() => null);
    if (!rawBody || typeof rawBody !== "object") {
      return NextResponse.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
    }

    const db = await getDb();
    const saved = await getSetting<Partial<CalendlyConfig>>(db, "calendly_config");
    const cfg: CalendlyConfig = { ...DEFAULT_CALENDLY_CONFIG, ...(saved || {}) };

    // Optional token check if webhookSigningKey is configured and passed via ?secret=
    const querySecret = req.nextUrl.searchParams.get("secret")?.trim();
    if (cfg.webhookSigningKey && querySecret && querySecret !== cfg.webhookSigningKey.trim()) {
      return NextResponse.json({ ok: false, error: "Unauthorized webhook secret" }, { status: 401 });
    }

    const eventType = String(rawBody.event || "");
    const payload = rawBody.payload || {};
    const inviteeEmail = String(payload.email || "").trim().toLowerCase();
    const inviteeName = String(payload.name || "").trim() || null;
    const eventUri = typeof payload.event === "string" ? payload.event : payload.scheduled_event?.uri || null;
    const inviteeUri = typeof payload.uri === "string" ? payload.uri : null;

    let companyId: string | null = null;
    if (inviteeEmail) {
      const [contactHit] = await db
        .select({ companyId: contacts.companyId })
        .from(contacts)
        .where(ilike(contacts.email, inviteeEmail))
        .limit(1);
      if (contactHit?.companyId) {
        companyId = contactHit.companyId;
      }
    }

    if (!companyId && inviteeName) {
      const [companyHit] = await db
        .select({ id: companies.id })
        .from(companies)
        .where(ilike(companies.name, `%${inviteeName}%`))
        .limit(1);
      if (companyHit?.id) companyId = companyHit.id;
    }

    if (!companyId) {
      return NextResponse.json({
        ok: true,
        ignored: true,
        reason: "No matching CRM prospect found for Calendly invitee email/name.",
      });
    }

    if (eventType === "invitee.created") {
      const apiDetails = await fetchCalendlyEventDetails(
        cfg.personalAccessToken,
        eventUri,
        inviteeUri
      );
      const startTime =
        apiDetails.startTimeIso ||
        payload.scheduled_event?.start_time ||
        new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const joinUrl =
        apiDetails.joinUrl ||
        payload.scheduled_event?.location?.join_url ||
        eventUri ||
        cfg.realEstateUrl ||
        cfg.defaultUrl;

      await bookDiscoveryMeeting(db, {
        companyId,
        meetingAt: startTime,
        platform: "CALENDLY",
        meetingUrl: joinUrl,
        attendeeName: inviteeName,
        attendeeEmail: inviteeEmail || null,
        bookedBy: "Calendly Sync",
        prepNotes: "Automatically synced from Calendly booking.",
        sendConfirmationEmail: false,
      });

      revalidatePath("/caller");
      revalidatePath("/pipeline");
      revalidatePath("/analytics");
      revalidatePath("/admin/monitor");
      return NextResponse.json({ ok: true, synced: "invitee.created", companyId });
    }

    if (eventType === "invitee.canceled") {
      const [activeMtg] = await db
        .select({ id: meetings.id })
        .from(meetings)
        .where(
          and(
            eq(meetings.companyId, companyId),
            inArray(meetings.status, ["SCHEDULED", "RESCHEDULED"])
          )
        )
        .orderBy(desc(meetings.meetingAt))
        .limit(1);

      if (activeMtg) {
        await updateMeetingOutcome(db, {
          meetingId: activeMtg.id,
          status: "NO_SHOW",
          outcomeNotes: payload.cancellation?.reason
            ? `Calendly canceled/no-show: ${payload.cancellation.reason}`
            : "Calendly meeting canceled — queued for recovery follow-up",
          actor: "Calendly Sync",
        });
      }

      revalidatePath("/caller");
      revalidatePath("/pipeline");
      revalidatePath("/analytics");
      revalidatePath("/admin/monitor");
      return NextResponse.json({ ok: true, synced: "invitee.canceled", companyId });
    }

    return NextResponse.json({ ok: true, ignored: true, eventType });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Calendly webhook error" },
      { status: 500 }
    );
  }
}
