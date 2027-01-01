import { Server, CheckCircle2, Circle, AlertTriangle } from "lucide-react";
import { requireEmailPageContext } from "../_context";
import { getEmailCommandCenterData } from "@/server/repo/email-automation";
import { getMillionVerifierCredits } from "@/server/integrations/millionverifier";
import { Banner, Card, CardHeader, EmptyState, Pill } from "../email-ui";

export const dynamic = "force-dynamic";

function accountState(status: unknown): { label: string; cls: string } {
  const n = Number(status);
  if (n === 1) return { label: "Connected", cls: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" };
  if (n === 2) return { label: "Paused", cls: "border-amber-500/25 bg-amber-500/10 text-amber-300" };
  if (Number.isFinite(n) && n < 0)
    return { label: "Needs attention", cls: "border-rose-500/25 bg-rose-500/10 text-rose-300" };
  return { label: "Unknown", cls: "border-[#27272a] bg-[#111114] text-zinc-400" };
}

function warmupState(status: unknown): { label: string; cls: string } {
  const n = Number(status);
  if (n === 1) return { label: "Warmup on", cls: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" };
  if (n === 0) return { label: "Warmup off", cls: "border-amber-500/25 bg-amber-500/10 text-amber-300" };
  if (Number.isFinite(n) && n < 0)
    return { label: "Warmup problem", cls: "border-rose-500/25 bg-rose-500/10 text-rose-300" };
  return { label: "Warmup unknown", cls: "border-[#27272a] bg-[#111114] text-zinc-400" };
}

export default async function EmailMailboxesPage() {
  const { db, ctx } = await requireEmailPageContext();
  const [data, mv] = await Promise.all([
    getEmailCommandCenterData(db, ctx.market.id, { remote: true }),
    getMillionVerifierCredits(),
  ]);
  const accounts = data.accounts;
  const warmed = accounts.filter((a) => Number(a.warmup_status) === 1).length;

  const mvLabel = !mv.configured
    ? "MillionVerifier key not configured (optional bounce shield)"
    : mv.credits === null
    ? "MillionVerifier key saved on server"
    : mv.credits > 0
    ? `MillionVerifier connected (${mv.credits.toLocaleString()} credits remaining)`
    : "MillionVerifier connected (0 credits — top up before bulk sends)";

  const checklist = [
    { done: data.configured, label: "Instantly API v2 key connected on the server" },
    { done: mv.configured && (mv.credits ?? 0) > 0, label: mvLabel },
    { done: accounts.length >= 2, label: "At least 2 secondary-domain mailboxes connected" },
    { done: accounts.length > 0 && warmed === accounts.length, label: "Warmup enabled on every mailbox (run ~14 days before sending)" },
    { done: data.campaigns.length > 0, label: `A campaign is mapped to ${data.market?.name || "this niche"}` },
    { done: data.enrollments.length > 0, label: "Verified leads pushed into a sequence" },
  ];

  return (
    <div className="space-y-5">
      {data.remoteError && <Banner kind="err">{data.remoteError}</Banner>}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {accounts.length === 0 ? (
            <EmptyState
              icon={<Server className="h-5 w-5" />}
              title="No sending mailboxes connected"
              body="Buy 2–3 secondary domains, add mailboxes to Instantly, and switch warmup on. Never send cold email from your primary domain."
            />
          ) : (
            <Card>
              <CardHeader
                title="Sending mailboxes"
                subtitle={`${accounts.length} connected · ${warmed} warming`}
                icon={<Server className="h-4 w-4" />}
              />
              <ul className="divide-y divide-[#1f1f23]">
                {accounts.map((a) => {
                  const st = accountState(a.status);
                  const wu = warmupState(a.warmup_status);
                  const score = Number(a.stat_warmup_score ?? a.warmup_score);
                  const hasScore = Number.isFinite(score) && score >= 0;
                  return (
                    <li key={a.email} className="px-4 py-3.5">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-zinc-100">{a.email}</div>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            <Pill className={st.cls}>{st.label}</Pill>
                            <Pill className={wu.cls}>{wu.label}</Pill>
                            {a.daily_limit ? (
                              <Pill className="border-[#27272a] bg-[#111114] text-zinc-400">
                                {a.daily_limit}/day
                              </Pill>
                            ) : null}
                          </div>
                        </div>
                        {hasScore && (
                          <div className="w-full sm:w-40">
                            <div className="mb-1 flex justify-between text-[10px] uppercase tracking-wider text-zinc-500">
                              <span>Warmup health</span>
                              <span className="tabular-nums text-zinc-300">{Math.round(score)}%</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-[#1f1f23]">
                              <div
                                className={
                                  score >= 90
                                    ? "h-full bg-emerald-400"
                                    : score >= 70
                                    ? "h-full bg-amber-400"
                                    : "h-full bg-rose-400"
                                }
                                style={{ width: `${Math.min(100, Math.max(2, score))}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}
        </div>

        <Card className="h-fit">
          <CardHeader
            title="Launch readiness"
            subtitle="Everything needed before sending at scale"
            icon={<AlertTriangle className="h-4 w-4" />}
          />
          <ul className="space-y-3 p-4">
            {checklist.map((item) => (
              <li key={item.label} className="flex items-start gap-2.5 text-xs">
                {item.done ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <Circle className="mt-0.5 h-4 w-4 shrink-0 text-zinc-600" />
                )}
                <span className={item.done ? "text-zinc-300" : "text-zinc-500"}>{item.label}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
