import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/server/db/client";
import { markMemberInactive } from "@/server/repo/team";
import { getSessionMemberId } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    // Strictly authenticate the current session user — never accept client-supplied memberId
    const memberId = await getSessionMemberId();

    if (memberId && memberId !== "guest") {
      const db = await getDb();
      await markMemberInactive(db, memberId);
    }

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false, error: "Failed to mark leave" }, { status: 500 });
  }
}
