import React from "react";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { getActiveContext } from "@/server/repo/markets";
import { getActiveTeamMember } from "@/server/repo/team";
import { canMemberAccessPath, getDefaultRouteForMember } from "@/server/domain/team";
import { companies, contacts, auditLogs, leadScores, meetings } from "@/server/db/schema";
import { desc, inArray, ne, eq, and } from "drizzle-orm";
import { POST_APPROVAL, type LifecycleStatus } from "@/server/domain/lifecycle";
import { pickBestContact } from "@/server/domain/contact";
import type { LeadRow } from "@/server/repo/queue";
import { PipelineClient } from "./pipeline-client";

export const dynamic = "force-dynamic";

export default async function PipelinePage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string }>;
}) {
  const db = await getDb();
  const [ctx, { activeMember, allMembers }] = await Promise.all([
    getActiveContext(db),
    getActiveTeamMember(db),
  ]);

  if (!canMemberAccessPath(activeMember, "/pipeline")) {
    redirect(getDefaultRouteForMember(activeMember));
  }

  const { market, tenant, allMarkets } = ctx;
  const isOwnerOrManager =
    activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings);

  async function loadChannelBundle(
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
                  inArray(
                    auditLogs.action,
                    isEmailChannel
                      ? [
                          "caller.call_logged",
                          "MEETING_BOOKED_STRUCTURED",
                          "PROSPECT_EMAIL_SENT",
                        ]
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
          ])
        : [[], []];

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
          createdAt: row.createdAt ? row.createdAt.toISOString() : new Date().toISOString(),
        };
      })
      .filter((evt) => Boolean(evt.callOutcome));

    const leadRows: LeadRow[] = companyRows.map((r): LeadRow => ({
      id: r.id,
      name: r.name,
      address: null,
      city: r.city,
      state: r.state,
      website: r.website,
      domain: null,
      status: r.status as LifecycleStatus,
      phoneDisplay: r.phoneDisplay,
      facts: (r.facts as Record<string, unknown>) ?? {},
      icpScore: scoreMap.get(r.id) ?? null,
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
    }));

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

  const [deals, scoresRows] = await Promise.all([
    db
      .select()
      .from(companies)
      .where(and(eq(companies.marketId, market.id), ne(companies.dealStage, "NONE")))
      .orderBy(desc(companies.updatedAt)),
    db
      .select({
        companyId: leadScores.companyId,
        icpScore: leadScores.icpScore,
      })
      .from(leadScores)
      .where(eq(leadScores.status, "CURRENT")),
  ]);

  const scoreMap = new Map<string, number | null>();
  for (const s of scoresRows) {
    scoreMap.set(s.companyId, s.icpScore ?? null);
  }

  const isCurrentMarketEmail =
    market.key === "product_marketing" || market.category === "product_marketing";

  // Owner/Manager can inspect BOTH isolated channels cleanly without cross-mixing leads
  const pairedCallingMarket = isOwnerOrManager && isCurrentMarketEmail
    ? allMarkets.find((m) => m.key === "realestate") ??
      allMarkets.find((m) => m.key !== "product_marketing" && m.category !== "product_marketing" && (m.approvedCount > 0 || m.leadCount > 0))
    : undefined;
  const pairedEmailMarket = isOwnerOrManager && !isCurrentMarketEmail
    ? allMarkets.find((m) => m.key === "product_marketing" || m.category === "product_marketing")
    : undefined;

  const dealCompanyIds = deals.map((c) => c.id);

  const [allContacts, primaryBundle, companionBundle] = await Promise.all([
    dealCompanyIds.length > 0
      ? db
          .select()
          .from(contacts)
          .where(inArray(contacts.companyId, dealCompanyIds))
      : Promise.resolve([]),
    loadChannelBundle(market.id, market.name, market.key, scoreMap, isCurrentMarketEmail),
    pairedEmailMarket
      ? loadChannelBundle(
          pairedEmailMarket.id,
          pairedEmailMarket.name,
          pairedEmailMarket.key,
          scoreMap,
          true
        )
      : pairedCallingMarket
      ? loadChannelBundle(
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

  const sp = searchParams ? await searchParams : {};
  const initialTab = sp?.tab === "analytics" ? "ANALYTICS" : "PIPELINE";

  return (
    <PipelineClient
      initialDeals={deals}
      contacts={allContacts}
      activeMember={activeMember}
      leads={primaryBundle.leads}
      teamCallers={allMembers}
      callEvents={primaryBundle.callEvents}
      structuredMeetings={primaryBundle.structuredMeetings}
      callingBundle={callingBundle}
      emailBundle={emailBundle}
      marketKey={market.key}
      marketCategory={market.category}
      marketName={market.name}
      tenantName={tenant.name}
      initialTab={initialTab}
    />
  );
}
