import React from "react";
import { requireEmailPageContext } from "./_context";
import { getEmailHotReplyCount } from "@/server/repo/email-automation";
import { isInstantlyConfigured } from "@/server/integrations/instantly";
import { EmailSubNav } from "./email-subnav";

export const dynamic = "force-dynamic";

export default async function EmailLayout({ children }: { children: React.ReactNode }) {
  const { db, ctx } = await requireEmailPageContext();
  const hotCount = await getEmailHotReplyCount(db, ctx.market.id).catch(() => 0);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
      <EmailSubNav
        hotCount={hotCount}
        configured={isInstantlyConfigured()}
        nicheName={ctx.market.name}
      />
      {children}
    </div>
  );
}
