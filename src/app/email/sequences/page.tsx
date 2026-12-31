import { requireEmailPageContext } from "../_context";
import { getEmailCommandCenterData } from "@/server/repo/email-automation";
import { SequencesView } from "./sequences-view";
import type { EmailWorkspaceData } from "../email-types";

export const dynamic = "force-dynamic";

export default async function EmailSequencesPage() {
  const { db, ctx } = await requireEmailPageContext();
  const data = await getEmailCommandCenterData(db, ctx.market.id, { remote: false });
  return <SequencesView data={JSON.parse(JSON.stringify(data)) as EmailWorkspaceData} />;
}
