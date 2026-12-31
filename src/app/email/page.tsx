import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { bootstrap } from "@/server/db/bootstrap";
import { AppShell } from "@/components/app-shell";
import { getActiveContext } from "@/server/repo/markets";
import { getActiveTeamMember } from "@/server/repo/team";
import { getDefaultRouteForMember, canMemberAccessPath } from "@/server/domain/team";
import { getEmailCommandCenterData } from "@/server/repo/email-automation";
import { EmailCommandCenter } from "./email-command-center";

export const dynamic = "force-dynamic";

export default async function EmailAutomationPage() {
  const db = await getDb();
  await bootstrap(db);
  const { activeMember, allMembers } = await getActiveTeamMember(db);
  if (!activeMember || activeMember.id === "guest") {
    redirect("/login");
  }
  if (!canMemberAccessPath(activeMember, "/email")) {
    redirect(getDefaultRouteForMember(activeMember));
  }

  const ctx = await getActiveContext(db);
  const data = await getEmailCommandCenterData(db, ctx.market.id);

  return (
    <AppShell
      activeTenant={ctx.tenant}
      allTenants={ctx.allTenants}
      activeMarket={ctx.market}
      tenantMarkets={ctx.tenantMarkets}
      allMarkets={ctx.allMarkets}
      activeMember={activeMember}
      allMembers={allMembers}
    >
      <EmailCommandCenter initialData={JSON.parse(JSON.stringify(data))} />
    </AppShell>
  );
}
