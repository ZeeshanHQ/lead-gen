import { NextResponse } from "next/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { auditLogs, companies, leadScores, meetings } from "@/server/db/schema";
import { getActiveContext } from "@/server/repo/markets";
import { getActiveTeamMember } from "@/server/repo/team";
import { canMemberAccessPath } from "@/server/domain/team";
import { isMemberAllowedInMarket, requireAuthenticatedMember } from "@/server/auth-guards";
import { POST_APPROVAL } from "@/server/domain/lifecycle";
import {
  buildCallEvents,
  computeEmailFunnel,
  computeFunnel,
  type AuditCallInput,
  type FunnelLead,
  type FunnelMeetingInput,
  type FunnelMember,
  type Timeframe,
} from "@/server/domain/funnel-analytics";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const timeframe = (searchParams.get("timeframe") || "ALL") as Timeframe;
    const scope = searchParams.get("scope") || "ALL";
    const requestedMarketId = searchParams.get("marketId");

    const db = await getDb();
    const { activeMember, allMembers } = await requireAuthenticatedMember(db);
    if (!canMemberAccessPath(activeMember, "/analytics")) {
      return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
    }
    const ctx = await getActiveContext(db);

    const isOwnerOrManager =
      activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);
    const marketId = requestedMarketId || ctx.market.id;

    if (requestedMarketId && !(await isMemberAllowedInMarket(db, activeMember, requestedMarketId))) {
      return NextResponse.json(
        { ok: false, error: "Forbidden: Market access denied" },
        { status: 403 }
      );
    }
    const effectiveScope = isOwnerOrManager ? scope : activeMember.id;

    const [companyRows, scoresRows] = await Promise.all([
      db
        .select({
          id: companies.id,
          name: companies.name,
          state: companies.state,
          status: companies.status,
          facts: companies.facts,
          notes: companies.notes,
          assignedMemberId: companies.assignedMemberId,
          qualificationStatus: companies.qualificationStatus,
          dealStage: companies.dealStage,
          dealValueUsd: companies.dealValueUsd,
          createdAt: companies.createdAt,
          updatedAt: companies.updatedAt,
        })
        .from(companies)
        .where(and(eq(companies.marketId, marketId), inArray(companies.status, POST_APPROVAL)))
        .orderBy(desc(companies.createdAt)),
      db
        .select({
          companyId: leadScores.companyId,
          icpScore: leadScores.icpScore,
        })
        .from(leadScores)
        .where(eq(leadScores.status, "CURRENT")),
    ]);

    const isEmailMarket =
      ctx.market.key === "product_marketing" || ctx.market.category === "product_marketing";
    const companyIds = companyRows.map((c) => c.id);
    const [rawAuditRows, meetingRows] =
      companyIds.length > 0
        ? await Promise.all([
            db
              .select({
                id: auditLogs.id,
                action: auditLogs.action,
                actor: auditLogs.actor,
                companyId: auditLogs.companyId,
                details: auditLogs.details,
                createdAt: auditLogs.createdAt,
              })
              .from(auditLogs)
              .where(
                and(
                  inArray(
                    auditLogs.action,
                    isEmailMarket
                      ? [
                          "caller.call_logged",
                          "MEETING_BOOKED_STRUCTURED",
                          "PROSPECT_EMAIL_SENT",
                        ]
                      : ["caller.call_logged", "MEETING_BOOKED_STRUCTURED"]
                  ),
                  inArray(auditLogs.companyId, companyIds)
                )
              )
              .orderBy(desc(auditLogs.createdAt)),
            db
              .select({
                id: meetings.id,
                companyId: meetings.companyId,
                status: meetings.status,
                meetingAt: meetings.meetingAt,
                platform: meetings.platform,
              })
              .from(meetings)
              .where(inArray(meetings.companyId, companyIds)),
          ])
        : [[], []];

    const scoreMap = new Map<string, number | null>();
    for (const s of scoresRows) {
      scoreMap.set(s.companyId, s.icpScore ?? null);
    }

    const funnelLeads: FunnelLead[] = companyRows.map((l) => ({
      id: l.id,
      name: l.name,
      state: l.state,
      status: l.status,
      notes: l.notes,
      facts: (l.facts as Record<string, unknown>) ?? {},
      icpScore: scoreMap.get(l.id) ?? null,
      assignedMemberId: l.assignedMemberId || null,
      createdAtMs: l.createdAt ? new Date(l.createdAt).getTime() : null,
      updatedAtMs: l.updatedAt ? new Date(l.updatedAt).getTime() : null,
      qualificationStatus: l.qualificationStatus || null,
      dealStage: l.dealStage || null,
      dealValueUsd: l.dealValueUsd || null,
    }));

    const auditInputs: AuditCallInput[] = rawAuditRows
      .map((row) => {
        const details = (row.details ?? {}) as Record<string, unknown>;
        let callOutcome =
          typeof details.callOutcome === "string" ? details.callOutcome : undefined;
        let notes = typeof details.notes === "string" ? details.notes : "";
        if (row.action === "MEETING_BOOKED_STRUCTURED" && !callOutcome) {
          callOutcome = "MEETING_BOOKED";
          notes =
            notes ||
            (typeof details.title === "string"
              ? `Meeting Booked: ${details.title}`
              : "Meeting Booked");
        } else if (row.action === "PROSPECT_EMAIL_SENT" && !callOutcome) {
          callOutcome = "CALL_COMPLETED";
          notes =
            notes ||
            (typeof details.subject === "string"
              ? `Email Sent: ${details.subject}`
              : "Email Sent");
        }
        return {
          id: row.id,
          actor: row.actor,
          companyId: row.companyId,
          callOutcome: callOutcome || "",
          notes,
          createdAtMs: new Date(row.createdAt).getTime(),
        };
      })
      .filter((e): e is AuditCallInput => Boolean(e.callOutcome));

    const funnelMembers: FunnelMember[] = allMembers.map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      title: m.title || "Sales Caller",
    }));

    const nowMs = Date.now();
    const events = buildCallEvents(funnelLeads, auditInputs, funnelMembers, nowMs);
    const structuredMeetings: FunnelMeetingInput[] = meetingRows.map((m) => ({
      id: m.id,
      companyId: m.companyId,
      status: m.status,
      meetingAtMs: m.meetingAt ? new Date(m.meetingAt).getTime() : 0,
      platform: m.platform,
    }));
    const funnel = computeFunnel(
      funnelLeads,
      events,
      funnelMembers,
      {
        scope: effectiveScope,
        timeframe,
        nowMs,
      },
      structuredMeetings
    );
    const emailFunnel = isEmailMarket
      ? computeEmailFunnel(
          funnelLeads,
          events,
          funnelMembers,
          { scope: effectiveScope, timeframe, nowMs },
          structuredMeetings
        )
      : null;

    const meetingAttendance = {
      total: meetingRows.length,
      scheduled: meetingRows.filter((m) => m.status === "SCHEDULED").length,
      completed: meetingRows.filter((m) => m.status === "COMPLETED").length,
      noShow: meetingRows.filter((m) => m.status === "NO_SHOW").length,
      rescheduled: meetingRows.filter((m) => m.status === "RESCHEDULED").length,
      cancelled: meetingRows.filter((m) => m.status === "CANCELLED").length,
    };

    return NextResponse.json({
      ok: true,
      channel: isEmailMarket ? "email" : "calling",
      market: { id: marketId, name: ctx.market.name, key: ctx.market.key },
      auditEventsLoaded: auditInputs.length,
      funnel,
      emailFunnel,
      meetingAttendance,
    });
  } catch (err) {
    console.error("[/api/analytics/funnel] Error:", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to compute funnel analytics" },
      { status: 500 }
    );
  }
}
