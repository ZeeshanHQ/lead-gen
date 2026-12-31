import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/server/db/client";
import { requirePermission, safeCompareSecret } from "@/server/auth-guards";
import { syncInstantlyWorkspaceState } from "@/server/repo/email-automation";

export const dynamic = "force-dynamic";

async function authorizeSync(req: NextRequest, db: Awaited<ReturnType<typeof getDb>>) {
  const configuredSecret = (process.env.INSTANTLY_SYNC_SECRET || "").trim();
  const authHeader = req.headers.get("authorization") || "";
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const headerSecret = req.headers.get("x-sync-secret") || bearerToken || "";

  if (configuredSecret && headerSecret && safeCompareSecret(headerSecret, configuredSecret)) {
    return { actor: "Instantly Sync Cron" };
  }

  const { activeMember } = await requirePermission(db, ["manageTeamAndSettings", "emailAutomation"]);
  return { actor: activeMember.name || "Workspace Owner" };
}

async function handleSync(req: NextRequest) {
  try {
    const db = await getDb();
    let actor = "Instantly Sync Worker";
    try {
      const auth = await authorizeSync(req, db);
      actor = auth.actor;
    } catch (authErr: any) {
      return NextResponse.json(
        { ok: false, error: authErr?.message || "Unauthorized" },
        { status: 401 }
      );
    }

    const marketId = req.nextUrl.searchParams.get("marketId") || null;
    const summary = await syncInstantlyWorkspaceState(db, { marketId, actor });

    try {
      revalidatePath("/email");
      revalidatePath("/caller");
      revalidatePath("/analytics");
    } catch {
      // ignore in non-request contexts
    }

    return NextResponse.json({ ok: true, ...summary, timestamp: new Date().toISOString() });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Instantly sync failed" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  return handleSync(req);
}

export async function GET(req: NextRequest) {
  return handleSync(req);
}
