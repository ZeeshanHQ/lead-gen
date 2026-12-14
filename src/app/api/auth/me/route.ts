import { NextResponse } from "next/server";
import { getDb } from "@/server/db/client";
import { getActiveTeamMember } from "@/server/repo/team";
import { getActiveContext } from "@/server/repo/markets";
import { sanitizeMemberForClient } from "@/server/auth-guards";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = await getDb();
    const { activeMember } = await getActiveTeamMember(db);
    if (!activeMember || activeMember.id === "guest") {
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
    const ctx = await getActiveContext(db);

    return NextResponse.json(
      {
        ok: true,
        activeMember: sanitizeMemberForClient(activeMember, { includeInviteToken: false }),
        activeMarket: ctx.market,
        allMarkets: ctx.allMarkets,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: "Failed to load session" },
      { status: 500 }
    );
  }
}
