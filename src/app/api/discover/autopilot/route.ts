import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/server/db/client";
import { requireOwnerOrManager, safeCompareSecret } from "@/server/auth-guards";
import { runAutopilotTick } from "@/server/research/autopilot";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function authorizeAutopilot(req: NextRequest, db: Awaited<ReturnType<typeof getDb>>) {
  const configuredSecret = (process.env.INSTANTLY_SYNC_SECRET || "").trim();
  const authHeader = req.headers.get("authorization") || "";
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const headerSecret = req.headers.get("x-sync-secret") || bearerToken || "";

  if (configuredSecret && headerSecret && safeCompareSecret(headerSecret, configuredSecret)) {
    return { actor: "Auto-Pilot Background Cron" };
  }

  const { activeMember } = await requireOwnerOrManager(db);
  return { actor: activeMember.name || "Workspace Owner" };
}

async function handleAutopilot(req: NextRequest) {
  try {
    const db = await getDb();
    let actor = "Auto-Pilot Cron";
    try {
      const auth = await authorizeAutopilot(req, db);
      actor = auth.actor;
    } catch (authErr: any) {
      return NextResponse.json(
        { ok: false, error: authErr?.message || "Unauthorized" },
        { status: 401 }
      );
    }

    const forceMemberId = req.nextUrl.searchParams.get("memberId") || undefined;
    const result = await runAutopilotTick(db, {
      actor,
      forceMemberId,
      waitForCompletion: true,
    });

    try {
      revalidatePath("/discover");
      revalidatePath("/caller");
      revalidatePath("/analytics");
    } catch {
      // ignore outside request lifecycle
    }

    return NextResponse.json({
      ...result,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Auto-Pilot execution failed" },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleAutopilot(req);
}

export async function POST(req: NextRequest) {
  return handleAutopilot(req);
}
