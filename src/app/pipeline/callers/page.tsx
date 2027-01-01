import { SalesFunnelClient } from "@/app/analytics/analytics-client";
import { loadPipelineAnalyticsData, requirePipelinePageContext } from "../_data";

export const dynamic = "force-dynamic";

export default async function PipelineCallersPage() {
  const { db, activeMember, allMembers, ctx } = await requirePipelinePageContext();
  const { primaryBundle, callingBundle, emailBundle } = await loadPipelineAnalyticsData(
    db,
    ctx,
    activeMember
  );

  return (
    <SalesFunnelClient
      forcedTab="TEAM"
      leads={primaryBundle.leads}
      teamCallers={allMembers}
      callEvents={primaryBundle.callEvents}
      structuredMeetings={primaryBundle.structuredMeetings}
      callingBundle={callingBundle}
      emailBundle={emailBundle}
      marketKey={ctx.market.key}
      marketCategory={ctx.market.category}
      marketName={ctx.market.name}
      tenantName={ctx.tenant.name}
      isOwner={
        activeMember.role === "OWNER" || Boolean(activeMember.permissions.manageTeamAndSettings)
      }
      activeMemberId={activeMember.id}
      activeMemberName={activeMember.name}
    />
  );
}
