import { requireEmailPageContext } from "../_context";
import { getEmailCommandCenterData } from "@/server/repo/email-automation";
import { CampaignsView } from "./campaigns-view";
import type { EmailWorkspaceData } from "../email-types";

export const dynamic = "force-dynamic";

export default async function EmailCampaignsPage() {
  const { db, ctx } = await requireEmailPageContext();
  const data = await getEmailCommandCenterData(db, ctx.market.id, { remote: true });
  return <CampaignsView data={JSON.parse(JSON.stringify(data)) as EmailWorkspaceData} />;
}
