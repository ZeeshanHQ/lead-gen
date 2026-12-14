import { NextResponse } from "next/server";
import { getDbHandle } from "@/server/db/client";
import { getActiveContext } from "@/server/repo/markets";
import { listTeamMembers } from "@/server/repo/team";

export const dynamic = "force-dynamic";

/** Never exposes credentials: only host/port/user of DATABASE_URL are reported. */
function describeDatabaseUrl(): Record<string, unknown> {
  const raw = process.env.DATABASE_URL;
  if (!raw) return { configured: false, note: "DATABASE_URL missing, falling back to embedded PGlite" };
  try {
    const u = new URL(raw);
    return {
      configured: true,
      protocol: u.protocol.replace(":", ""),
      host: u.hostname,
      port: u.port || "(default)",
      user: u.username,
    };
  } catch {
    return { configured: true, parseable: false };
  }
}

function rootCause(err: unknown): string {
  let cur: unknown = err;
  let last = "";
  for (let i = 0; i < 6 && cur; i++) {
    if (cur instanceof Error) {
      const code = (cur as { code?: string }).code;
      last = code ? `${code}: ${cur.message}` : cur.message;
      cur = (cur as { cause?: unknown }).cause;
    } else {
      last = String(cur);
      break;
    }
  }
  return last;
}

export async function GET() {
  const startedAt = Date.now();
  try {
    const handle = await getDbHandle();
    const [ctx, members] = await Promise.all([
      getActiveContext(handle.db),
      listTeamMembers(handle.db),
    ]);

    // Never expose DB connection details, member counts, workspace names, or env key presence publicly
    return NextResponse.json(
      {
        ok: Boolean(ctx && members),
        status: "healthy",
        database: {
          connected: true,
          driver: handle.driver,
          latencyMs: Date.now() - startedAt,
        },
        timestamp: new Date().toISOString(),
      },
      { status: 200 }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        status: "unhealthy",
        timestamp: new Date().toISOString(),
      },
      { status: 500 }
    );
  }
}
