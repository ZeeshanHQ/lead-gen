import "server-only";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db/client";
import { bootstrap } from "@/server/db/bootstrap";
import { getActiveContext } from "@/server/repo/markets";
import { getActiveTeamMember } from "@/server/repo/team";
import { canMemberAccessPath, getDefaultRouteForMember } from "@/server/domain/team";

/**
 * Shared server guard for every /email/* page. The root layout already renders the
 * global AppShell (sidebar + header), so email pages must NEVER wrap themselves in it again.
 * Access is Owner-only unless the Owner explicitly grants `emailAutomation` to a member.
 */
export async function requireEmailPageContext() {
  const db = await getDb();
  await bootstrap(db);
  const { activeMember } = await getActiveTeamMember(db);
  if (!activeMember || activeMember.id === "guest") {
    redirect("/login");
  }
  if (!canMemberAccessPath(activeMember, "/email")) {
    redirect(getDefaultRouteForMember(activeMember));
  }
  const ctx = await getActiveContext(db);
  return { db, activeMember, ctx };
}
