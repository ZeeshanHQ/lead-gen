import { redirect } from "next/navigation";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { bootstrap } from "@/server/db/bootstrap";
import { auditLogs, companies, meetings } from "@/server/db/schema";
import { getActiveContext } from "@/server/repo/markets";
import { getActiveTeamMember } from "@/server/repo/team";
import { canViewSalesAnalytics, getDefaultRouteForMember } from "@/server/domain/team";
import type { FunnelLead, FunnelMeetingInput, AuditCallInput } from "@/server/domain/funnel-analytics";
import { POST_APPROVAL } from "@/server/domain/lifecycle";
import { CallerPerformanceView } from "./caller-performance-view";

export const dynamic = "force-dynamic";

export default async function CallerAnalyticsPage({
  searchParams,
}: {
  searchParams?: Promise<{ callerId?: string }>;
}) {
  const db = await getDb();
  await bootstrap(db);

  const [{ activeMember, allMembers }, ctx, sp] = await Promise.all([
    getActiveTeamMember(db),
    getActiveContext(db),
    searchParams ? searchParams : Promise.resolve({} as { callerId?: string }),
  ]);

  if (!activeMember || activeMember.id === "guest") {
    redirect("/login");
  }
  if (!canViewSalesAnalytics(activeMember)) {
    redirect(getDefaultRouteForMember(activeMember));
  }

  const isOwnerOrManager =
    activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);

  // Only Cold Callers use "My Performance"; Email Marketers go to their CRM
  if (!isOwnerOrManager && activeMember.role === "PRODUCT_MARKETING") {
    redirect("/caller");
  }

  const callerMembers = allMembers.filter((m) => m.role === "CALLER" && m.status === "ACTIVE");
  const targetMember = isOwnerOrManager
    ? callerMembers.find((c) => c.id === sp?.callerId) || callerMembers[0] || activeMember
    : activeMember;

  // Enforce niche isolation for target caller
  let effectiveMarket = ctx.market;
  if (
    targetMember.nicheScope === "SELECTED" &&
    Array.isArray(targetMember.allowedNicheIds) &&
    targetMember.allowedNicheIds.length > 0 &&
    !targetMember.allowedNicheIds.includes(ctx.market.id) &&
    !targetMember.allowedNicheIds.includes(ctx.market.key)
  ) {
    const matched = ctx.allMarkets.find(
      (m) =>
        targetMember.allowedNicheIds.includes(m.id) || targetMember.allowedNicheIds.includes(m.key)
    );
    if (matched) effectiveMarket = matched;
  }

  const companyRows = await db
    .select({
      id: companies.id,
      name: companies.name,
      state: companies.state,
      status: companies.status,
      facts: companies.facts,
      notes: companies.notes,
      assignedMemberId: companies.assignedMemberId,
      createdAt: companies.createdAt,
      updatedAt: companies.updatedAt,
      qualificationStatus: companies.qualificationStatus,
      dealStage: companies.dealStage,
      dealValueUsd: companies.dealValueUsd,
    })
    .from(companies)
    .where(
      and(
        eq(companies.marketId, effectiveMarket.id),
        eq(companies.assignedMemberId, targetMember.id),
        inArray(companies.status, POST_APPROVAL)
      )
    )
    .orderBy(desc(companies.createdAt));

  const ids = companyRows.map((c) => c.id);
  const [rawAuditRows, meetingRows] =
    ids.length > 0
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
                inArray(auditLogs.action, ["caller.call_logged", "MEETING_BOOKED_STRUCTURED"]),
                inArray(auditLogs.companyId, ids)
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
            .where(inArray(meetings.companyId, ids)),
        ])
      : [[], []];

  const funnelLeads: FunnelLead[] = companyRows.map((r) => ({
    id: r.id,
    name: r.name,
    state: r.state,
    status: r.status,
    notes: r.notes,
    facts: (r.facts as Record<string, unknown>) ?? {},
    icpScore: null,
    assignedMemberId: r.assignedMemberId,
    createdAtMs: r.createdAt ? r.createdAt.getTime() : null,
    updatedAtMs: r.updatedAt ? r.updatedAt.getTime() : null,
    qualificationStatus: r.qualificationStatus,
    dealStage: r.dealStage,
    dealValueUsd: null, // Never expose dollar figures to caller performance view
  }));

  const auditInputs: AuditCallInput[] = rawAuditRows
    .map((row) => {
      const details = (row.details ?? {}) as Record<string, unknown>;
      let callOutcome = typeof details.callOutcome === "string" ? details.callOutcome : "";
      let notes = typeof details.notes === "string" ? details.notes : "";
      if (row.action === "MEETING_BOOKED_STRUCTURED" && !callOutcome) {
        callOutcome = "MEETING_BOOKED";
        notes = notes || "Meeting Booked";
      }
      return {
        id: row.id,
        actor: row.actor,
        companyId: row.companyId,
        callOutcome,
        notes,
        createdAtMs: row.createdAt ? row.createdAt.getTime() : Date.now(),
      };
    })
    .filter((e) => Boolean(e.callOutcome));

  const structuredMeetings: FunnelMeetingInput[] = meetingRows.map((m) => ({
    id: m.id,
    companyId: m.companyId,
    status: m.status,
    meetingAtMs: m.meetingAt ? m.meetingAt.getTime() : 0,
    platform: m.platform,
  }));

  return (
    <CallerPerformanceView
      callerId={targetMember.id}
      callerName={targetMember.name}
      marketName={effectiveMarket.name}
      leads={funnelLeads}
      auditInputs={auditInputs}
      structuredMeetings={structuredMeetings}
      isOwnerPreview={isOwnerOrManager}
      previewCallers={callerMembers.map((c) => ({ id: c.id, name: c.name }))}
    />
  );
}
