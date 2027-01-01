import React from "react";
import { PipelineClient } from "./pipeline-client";
import {
  loadDealsKanbanData,
  loadPipelineAnalyticsData,
  requirePipelinePageContext,
} from "./_data";

export const dynamic = "force-dynamic";

export default async function PipelinePage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string }>;
}) {
  const { db, activeMember, allMembers, ctx } = await requirePipelinePageContext();
  const { market, tenant } = ctx;
  const sp = searchParams ? await searchParams : {};

  if (sp?.tab === "analytics") {
    const { redirect } = await import("next/navigation");
    redirect("/pipeline/funnel");
  }

  const [{ deals, allContacts }, { primaryBundle, callingBundle, emailBundle }] = await Promise.all([
    loadDealsKanbanData(db, market.id),
    loadPipelineAnalyticsData(db, ctx, activeMember),
  ]);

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
      initialTab="PIPELINE"
      hideTopSwitch
    />
  );
}
