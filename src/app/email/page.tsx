import { requireEmailPageContext } from "./_context";
import { getEmailCommandCenterData } from "@/server/repo/email-automation";
import { HotRepliesView } from "./hot-replies-view";
import type { EmailWorkspaceData } from "./email-types";

export const dynamic = "force-dynamic";

export default async function EmailHotRepliesPage() {
  const { db, ctx } = await requireEmailPageContext();
  const data = await getEmailCommandCenterData(db, ctx.market.id, { remote: false });
  return <HotRepliesView data={JSON.parse(JSON.stringify(data)) as EmailWorkspaceData} />;
}
