import "server-only";
import { redirect } from "next/navigation";
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { bootstrap } from "@/server/db/bootstrap";
import {
  auditLogs,
  companies,
  companySourceRefs,
  contacts,
  emailCampaigns,
  emailSequenceEnrollments,
  leadScores,
  markets,
  meetings,
} from "@/server/db/schema";
import { getActiveContext } from "@/server/repo/markets";
import { getActiveTeamMember } from "@/server/repo/team";
import { canMemberAccessPath, getDefaultRouteForMember } from "@/server/domain/team";
import { POST_APPROVAL, type LifecycleStatus } from "@/server/domain/lifecycle";
import { pickBestContact } from "@/server/domain/contact";
import type { LeadRow } from "@/server/repo/queue";

export async function requirePipelinePageContext() {
  const db = await getDb();
  await bootstrap(db);
  const [{ activeMember, allMembers }, ctx] = await Promise.all([
    getActiveTeamMember(db),
    getActiveContext(db),
  ]);

  if (!activeMember || activeMember.id === "guest") {
    redirect("/login");
  }
  if (!canMemberAccessPath(activeMember, "/pipeline")) {
    redirect(getDefaultRouteForMember(activeMember));
  }

  return { db, activeMember, allMembers, ctx };
}

export async function loadChannelBundle(
  db: Awaited<ReturnType<typeof getDb>>,
  targetMarketId: string,
  targetMarketName: string,
  targetMarketKey: string,
  scoreMap: Map<string, number | null>,
  isEmailChannel = false
) {
  const companyRows = await db
    .select({
      id: companies.id,
      name: companies.name,
      city: companies.city,
      state: companies.state,
      status: companies.status,
      facts: companies.facts,
      notes: companies.notes,
      assignedMemberId: companies.assignedMemberId,
      assignedMemberName: companies.assignedMemberName,
      qualificationStatus: companies.qualificationStatus,
      dealStage: companies.dealStage,
      dealValueUsd: companies.dealValueUsd,
      createdAt: companies.createdAt,
      updatedAt: companies.updatedAt,
      phoneDisplay: companies.phoneDisplay,
      website: companies.website,
    })
    .from(companies)
    .where(and(eq(companies.marketId, targetMarketId), inArray(companies.status, POST_APPROVAL)))
    .orderBy(desc(companies.createdAt));

  const ids = companyRows.map((c) => c.id);
  const [rawAuditRows, meetingRows, scopedScores] =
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
                inArray(
                  auditLogs.action,
                  isEmailChannel
                    ? ["caller.call_logged", "MEETING_BOOKED_STRUCTURED", "PROSPECT_EMAIL_SENT"]
                    : ["caller.call_logged", "MEETING_BOOKED_STRUCTURED"]
                ),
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
          db
            .select({
              companyId: leadScores.companyId,
              icpScore: leadScores.icpScore,
            })
            .from(leadScores)
            .where(and(eq(leadScores.status, "CURRENT"), inArray(leadScores.companyId, ids))),
        ])
      : [[], [], []];

  const scopedScoreMap = new Map<string, number | null>(
    scopedScores.map((s) => [s.companyId, s.icpScore ?? null])
  );

  const events = rawAuditRows
    .map((row) => {
      const details = (row.details ?? {}) as Record<string, unknown>;
      let callOutcome =
        typeof details.callOutcome === "string" ? details.callOutcome : undefined;
      let notes = typeof details.notes === "string" ? details.notes : "";
      if (row.action === "MEETING_BOOKED_STRUCTURED" && !callOutcome) {
        callOutcome = "MEETING_BOOKED";
        notes =
          notes ||
          (typeof details.title === "string" ? `Meeting Booked: ${details.title}` : "Meeting Booked");
      } else if (row.action === "PROSPECT_EMAIL_SENT" && !callOutcome) {
        callOutcome = "CALL_COMPLETED";
        notes =
          notes ||
          (typeof details.subject === "string" ? `Email Sent: ${details.subject}` : "Email Sent");
      }
      return {
        id: row.id,
        actor: row.actor,
        companyId: row.companyId,
        callOutcome: callOutcome || "",
        notes,
        createdAt: row.createdAt ? row.createdAt.toISOString() : new Date().toISOString(),
      };
    })
    .filter((evt) => Boolean(evt.callOutcome));

  const leadRows: LeadRow[] = companyRows.map((r): LeadRow => {
    const rawFacts = (r.facts as Record<string, any>) ?? {};
    const leanFacts: Record<string, unknown> = {};
    for (const k of ["bleeding_ads", "google_ads", "zillow_advertiser"]) {
      if (rawFacts[k] !== undefined) leanFacts[k] = rawFacts[k];
    }
    return {
      id: r.id,
      name: r.name,
      address: null,
      city: r.city,
      state: r.state,
      website: r.website,
      domain: null,
      status: r.status as LifecycleStatus,
      phoneDisplay: r.phoneDisplay,
      facts: leanFacts,
      icpScore: scopedScoreMap.get(r.id) ?? scoreMap.get(r.id) ?? null,
      researchConfidence: null,
      grade: null,
      owner: null,
      best: pickBestContact([], r.phoneDisplay),
      hasDecisionMaker: false,
      hasDirectContact: false,
      evidenceCount: 0,
      lastVerifiedAt: null,
      stale: false,
      neverVerified: false,
      discoveredVia: "",
      sources: [],
      researchSummary: null,
      notes: r.notes,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      approvedAt: null,
      assignedMemberId: r.assignedMemberId,
      assignedMemberName: r.assignedMemberName,
      qualificationStatus: r.qualificationStatus,
      dealStage: r.dealStage,
      dealValueUsd: r.dealValueUsd,
    };
  });

  const structuredMeetings = meetingRows.map((m) => ({
    id: m.id,
    companyId: m.companyId,
    status: m.status,
    meetingAtMs: m.meetingAt ? new Date(m.meetingAt).getTime() : 0,
    platform: m.platform,
  }));

  return {
    marketId: targetMarketId,
    marketKey: targetMarketKey,
    marketName: targetMarketName,
    leads: leadRows,
    callEvents: events,
    structuredMeetings,
  };
}

export async function loadPipelineAnalyticsData(
  db: Awaited<ReturnType<typeof getDb>>,
  ctx: Awaited<ReturnType<typeof getActiveContext>>,
  activeMember: { role: string; permissions: { manageTeamAndSettings?: boolean } }
) {
  const { market, allMarkets } = ctx;
  const isOwnerOrManager =
    activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);

  const scoreMap = new Map<string, number | null>();

  const isCurrentMarketEmail =
    market.key === "product_marketing" || market.category === "product_marketing";

  const pairedCallingMarket =
    isOwnerOrManager && isCurrentMarketEmail
      ? allMarkets.find((m) => m.key === "realestate") ??
        allMarkets.find(
          (m) =>
            m.key !== "product_marketing" &&
            m.category !== "product_marketing" &&
            (m.approvedCount > 0 || m.leadCount > 0)
        )
      : undefined;
  const pairedEmailMarket =
    isOwnerOrManager && !isCurrentMarketEmail
      ? allMarkets.find((m) => m.key === "product_marketing" || m.category === "product_marketing")
      : undefined;

  const [primaryBundle, companionBundle] = await Promise.all([
    loadChannelBundle(db, market.id, market.name, market.key, scoreMap, isCurrentMarketEmail),
    pairedEmailMarket
      ? loadChannelBundle(
          db,
          pairedEmailMarket.id,
          pairedEmailMarket.name,
          pairedEmailMarket.key,
          scoreMap,
          true
        )
      : pairedCallingMarket
      ? loadChannelBundle(
          db,
          pairedCallingMarket.id,
          pairedCallingMarket.name,
          pairedCallingMarket.key,
          scoreMap,
          false
        )
      : Promise.resolve(null),
  ]);

  const callingBundle = isCurrentMarketEmail ? companionBundle : primaryBundle;
  const emailBundle = isCurrentMarketEmail ? primaryBundle : companionBundle;

  return { primaryBundle, callingBundle, emailBundle };
}

export async function loadDealsKanbanData(
  db: Awaited<ReturnType<typeof getDb>>,
  marketId: string
) {
  const deals = await db
    .select()
    .from(companies)
    .where(
      and(
        eq(companies.marketId, marketId),
        or(
          ne(companies.dealStage, "NONE"),
          inArray(companies.status, ["MEETING_BOOKED", "DISCOVERY", "PROPOSAL", "PILOT", "CLOSED"])
        )
      )
    )
    .orderBy(desc(companies.updatedAt));

  const dealCompanyIds = deals.map((c) => c.id);
  const allContacts =
    dealCompanyIds.length > 0
      ? await db.select().from(contacts).where(inArray(contacts.companyId, dealCompanyIds))
      : [];

  return { deals, allContacts };
}

export interface SourceAttributionRow {
  provider: string;
  totalLeads: number;
  crmLeads: number;
  connectedLeads: number;
  meetingsBooked: number;
  closedWonCount: number;
  closedWonUsd: number;
}

export interface NicheAttributionRow {
  marketId: string;
  marketKey: string;
  marketName: string;
  crmLeads: number;
  dialsLogged: number;
  connectedLeads: number;
  emailsSent: number;
  emailReplies: number;
  meetingsBooked: number;
  meetingsAttended: number;
  closedWonCount: number;
  closedWonUsd: number;
}

export async function loadHormoziAttribution(db: Awaited<ReturnType<typeof getDb>>) {
  const [nicheRaw, sourceRaw, emailRaw, dialRaw, meetingRaw] = await Promise.all([
    db.execute(sql`
      SELECT m.id AS market_id, m.key AS market_key, m.name AS market_name,
        count(*) FILTER (WHERE c.status IN ('APPROVED','SYNCED','CALLING','CONNECTED','PAIN_FOUND','MEETING_BOOKED','DISCOVERY','PROPOSAL','PILOT','CLOSED','NURTURE','LOST'))::int AS crm_leads,
        count(*) FILTER (WHERE c.status IN ('CONNECTED','PAIN_FOUND','MEETING_BOOKED','DISCOVERY','PROPOSAL','PILOT','CLOSED'))::int AS connected_leads,
        count(*) FILTER (WHERE c.status = 'MEETING_BOOKED' OR c.deal_stage <> 'NONE')::int AS meetings_booked,
        count(*) FILTER (WHERE c.deal_stage = 'CLOSED_WON' OR c.status = 'CLOSED')::int AS closed_won_count,
        coalesce(sum(c.deal_value_usd) FILTER (WHERE c.deal_stage = 'CLOSED_WON' OR c.status = 'CLOSED'), 0)::int AS closed_won_usd
      FROM markets m
      LEFT JOIN companies c ON c.market_id = m.id
      GROUP BY m.id, m.key, m.name
      ORDER BY crm_leads DESC
    `),
    db.execute(sql`
      SELECT coalesce(csr.provider, 'tavily_web') AS provider,
        count(distinct c.id)::int AS total_leads,
        count(distinct c.id) FILTER (WHERE c.status IN ('APPROVED','SYNCED','CALLING','CONNECTED','PAIN_FOUND','MEETING_BOOKED','DISCOVERY','PROPOSAL','PILOT','CLOSED','NURTURE','LOST'))::int AS crm_leads,
        count(distinct c.id) FILTER (WHERE c.status IN ('CONNECTED','PAIN_FOUND','MEETING_BOOKED','DISCOVERY','PROPOSAL','PILOT','CLOSED'))::int AS connected_leads,
        count(distinct c.id) FILTER (WHERE c.status = 'MEETING_BOOKED' OR c.deal_stage <> 'NONE')::int AS meetings_booked,
        count(distinct c.id) FILTER (WHERE c.deal_stage = 'CLOSED_WON' OR c.status = 'CLOSED')::int AS closed_won_count,
        coalesce(sum(c.deal_value_usd) FILTER (WHERE c.deal_stage = 'CLOSED_WON' OR c.status = 'CLOSED'), 0)::int AS closed_won_usd
      FROM companies c
      LEFT JOIN company_source_refs csr ON csr.company_id = c.id
      GROUP BY 1
      ORDER BY crm_leads DESC
    `),
    db
      .select({
        marketId: emailCampaigns.marketId,
        sent: sql<number>`coalesce(sum(${emailCampaigns.sentCount}), 0)::int`,
        replies: sql<number>`coalesce(sum(${emailCampaigns.replyCount}), 0)::int`,
      })
      .from(emailCampaigns)
      .groupBy(emailCampaigns.marketId),
    db.execute(sql`
      SELECT c.market_id, count(*)::int AS dials
      FROM audit_logs al
      JOIN companies c ON c.id = al.company_id
      WHERE al.action = 'caller.call_logged'
      GROUP BY c.market_id
    `),
    db.execute(sql`
      SELECT c.market_id,
        count(*) FILTER (WHERE m.status = 'ATTENDED')::int AS attended
      FROM meetings m
      JOIN companies c ON c.id = m.company_id
      GROUP BY c.market_id
    `),
  ]);

  const toRows = <T>(res: unknown): T[] => (((res as any)?.rows ?? res ?? []) as T[]);
  const emailByMarket = new Map(emailRaw.map((r) => [r.marketId, r]));
  const dialsByMarket = new Map(
    toRows<{ market_id: string; dials: number }>(dialRaw).map((r) => [r.market_id, Number(r.dials)])
  );
  const attendedByMarket = new Map(
    toRows<{ market_id: string; attended: number }>(meetingRaw).map((r) => [
      r.market_id,
      Number(r.attended),
    ])
  );

  const byNiche: NicheAttributionRow[] = toRows<any>(nicheRaw)
    .filter((r) => Number(r.crm_leads) > 0 || (dialsByMarket.get(r.market_id) ?? 0) > 0)
    .map((r) => ({
      marketId: r.market_id,
      marketKey: r.market_key,
      marketName: r.market_name,
      crmLeads: Number(r.crm_leads ?? 0),
      dialsLogged: dialsByMarket.get(r.market_id) ?? 0,
      connectedLeads: Number(r.connected_leads ?? 0),
      emailsSent: Number(emailByMarket.get(r.market_id)?.sent ?? 0),
      emailReplies: Number(emailByMarket.get(r.market_id)?.replies ?? 0),
      meetingsBooked: Number(r.meetings_booked ?? 0),
      meetingsAttended: attendedByMarket.get(r.market_id) ?? 0,
      closedWonCount: Number(r.closed_won_count ?? 0),
      closedWonUsd: Number(r.closed_won_usd ?? 0),
    }));

  const bySource: SourceAttributionRow[] = toRows<any>(sourceRaw).map((r) => ({
    provider: String(r.provider || "tavily_web"),
    totalLeads: Number(r.total_leads ?? 0),
    crmLeads: Number(r.crm_leads ?? 0),
    connectedLeads: Number(r.connected_leads ?? 0),
    meetingsBooked: Number(r.meetings_booked ?? 0),
    closedWonCount: Number(r.closed_won_count ?? 0),
    closedWonUsd: Number(r.closed_won_usd ?? 0),
  }));

  return { byNiche, bySource };
}
