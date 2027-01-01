import React from "react";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { companies, auditLogs } from "@/server/db/schema";
import { requirePipelinePageContext } from "./_data";
import { PipelineSubNav } from "./pipeline-subnav";

export const dynamic = "force-dynamic";

export default async function PipelineLayout({ children }: { children: React.ReactNode }) {
  const { db, ctx } = await requirePipelinePageContext();

  const [dealsRow, dialsRow] = await Promise.all([
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(companies)
      .where(
        and(
          eq(companies.marketId, ctx.market.id),
          or(
            ne(companies.dealStage, "NONE"),
            inArray(companies.status, ["MEETING_BOOKED", "DISCOVERY", "PROPOSAL", "PILOT", "CLOSED"])
          )
        )
      ),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(auditLogs)
      .innerJoin(companies, eq(auditLogs.companyId, companies.id))
      .where(
        and(
          eq(companies.marketId, ctx.market.id),
          eq(auditLogs.action, "caller.call_logged")
        )
      ),
  ]);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
      <PipelineSubNav
        nicheName={ctx.market.name}
        activeDealsCount={Number(dealsRow[0]?.n ?? 0)}
        lifetimeDialsCount={Number(dialsRow[0]?.n ?? 0)}
      />
      {children}
    </div>
  );
}
