import { Activity, Mail, MailOpen, MessageSquareReply, CalendarCheck, ShieldBan } from "lucide-react";
import { requireEmailPageContext } from "../_context";
import { getEmailAnalytics } from "@/server/repo/email-automation";
import { Card, CardHeader, EmptyState, pct, Pill, prettyStatus, SENTIMENT_STYLE, StatTile, STATUS_STYLE } from "../email-ui";

export const dynamic = "force-dynamic";

function Bar({ value, max, className }: { value: number; max: number; className: string }) {
  const w = max > 0 ? Math.max(value > 0 ? 3 : 0, (value / max) * 100) : 0;
  return (
    <div className="h-2 overflow-hidden rounded-full bg-[#1f1f23]">
      <div className={className + " h-full rounded-full"} style={{ width: `${w}%` }} />
    </div>
  );
}

export default async function EmailAnalyticsPage() {
  const { db, ctx } = await requireEmailPageContext();
  const a = await getEmailAnalytics(db, ctx.market.id);
  const t = a.totals;

  if (t.campaigns === 0 && t.enrolled === 0) {
    return (
      <EmptyState
        icon={<Activity className="h-5 w-5" />}
        title="No email data yet for this niche"
        body="Map a campaign and push leads. Every figure on this page is read straight from the database — nothing is estimated or invented."
      />
    );
  }

  const funnel = [
    { label: "Enrolled", value: t.enrolled, bar: "bg-zinc-400" },
    { label: "Emails sent", value: t.sent, bar: "bg-sky-400" },
    { label: "Opened", value: t.opens, bar: "bg-violet-400" },
    { label: "Replied", value: t.replies, bar: "bg-amber-400" },
    { label: "Positive / question", value: t.positive, bar: "bg-emerald-400" },
    { label: "Meeting booked", value: t.booked, bar: "bg-emerald-300" },
  ];
  const funnelMax = Math.max(...funnel.map((f) => f.value), 1);
  const dailyMax = Math.max(...a.daily.map((d) => Math.max(d.outbound, d.inbound)), 1);
  const sentimentTotal = a.sentimentCounts.reduce((s, x) => s + x.count, 0);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile label="Emails sent" value={t.sent} icon={<Mail className="h-4 w-4" />} hint={`${t.enrolled} leads enrolled`} />
        <StatTile label="Open rate" value={pct(t.opens, t.sent)} tone="sky" icon={<MailOpen className="h-4 w-4" />} hint={`${t.opens} opens`} />
        <StatTile label="Reply rate" value={pct(t.replies, t.sent)} tone="amber" icon={<MessageSquareReply className="h-4 w-4" />} hint={`${t.replies} replies`} />
        <StatTile label="Positive rate" value={pct(t.positive, t.replies)} tone="emerald" hint={`${t.positive} of ${t.replies} replies`} />
        <StatTile label="Meetings booked" value={t.booked} tone="emerald" icon={<CalendarCheck className="h-4 w-4" />} hint={`${pct(t.booked, t.enrolled)} of enrolled`} />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader title="Conversion funnel" subtitle="Enrolled → booked, this niche only" icon={<Activity className="h-4 w-4" />} />
          <div className="space-y-3.5 p-4">
            {funnel.map((f, i) => (
              <div key={f.label}>
                <div className="mb-1 flex items-baseline justify-between text-xs">
                  <span className="text-zinc-300">{f.label}</span>
                  <span className="tabular-nums text-zinc-400">
                    <span className="font-semibold text-white">{f.value}</span>
                    {i > 0 && <span className="ml-2 text-zinc-600">{pct(f.value, funnel[i - 1]!.value)} of previous</span>}
                  </span>
                </div>
                <Bar value={f.value} max={funnelMax} className={f.bar} />
              </div>
            ))}
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Reply sentiment" subtitle="Auto-classified, human decides" />
          <div className="space-y-3 p-4">
            {a.sentimentCounts.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-500">No replies yet.</p>
            ) : (
              a.sentimentCounts
                .sort((x, y) => y.count - x.count)
                .map((s) => (
                  <div key={s.sentiment}>
                    <div className="mb-1 flex items-center justify-between text-xs">
                      <Pill className={SENTIMENT_STYLE[s.sentiment] || SENTIMENT_STYLE.NONE}>{prettyStatus(s.sentiment)}</Pill>
                      <span className="tabular-nums text-zinc-400">
                        {s.count} · {pct(s.count, sentimentTotal)}
                      </span>
                    </div>
                    <Bar value={s.count} max={sentimentTotal} className="bg-zinc-500" />
                  </div>
                ))
            )}
            <div className="grid grid-cols-2 gap-2 border-t border-[#1f1f23] pt-3 text-[11px] text-zinc-500">
              <div>Awaiting you: <span className="font-semibold text-amber-300">{t.awaitingHuman}</span></div>
              <div>You replied: <span className="font-semibold text-zinc-200">{t.humanReplied}</span></div>
              <div className="flex items-center gap-1"><ShieldBan className="h-3 w-3" /> Opt-outs: <span className="font-semibold text-rose-300">{t.unsubscribed}</span></div>
              <div>Hot-boosted: <span className="font-semibold text-zinc-200">{t.hotBoosted}</span></div>
            </div>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Last 14 days" subtitle="Outbound sends vs inbound replies logged" />
        <div className="p-4">
          <div className="flex h-36 items-end gap-1.5 sm:gap-2">
            {a.daily.map((d) => (
              <div key={d.day} className="group flex h-full flex-1 flex-col justify-end gap-0.5" title={`${d.day}: ${d.outbound} out, ${d.inbound} in`}>
                <div className="w-full rounded-sm bg-amber-400/80" style={{ height: `${(d.inbound / dailyMax) * 45}%`, minHeight: d.inbound ? 3 : 0 }} />
                <div className="w-full rounded-sm bg-sky-400/70" style={{ height: `${(d.outbound / dailyMax) * 45}%`, minHeight: d.outbound ? 3 : 0 }} />
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-between text-[10px] text-zinc-600">
            <span>{a.daily[0]?.day.slice(5)}</span>
            <span className="flex gap-3">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-sky-400/70" />Outbound</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-amber-400/80" />Inbound</span>
            </span>
            <span>{a.daily[a.daily.length - 1]?.day.slice(5)}</span>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader title="Offer-angle leaderboard" subtitle="Which hook earns replies and meetings" />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-xs">
              <thead className="border-b border-[#1f1f23] text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Angle</th>
                  <th className="px-3 py-2.5 text-right font-medium">Enrolled</th>
                  <th className="px-3 py-2.5 text-right font-medium">Reply %</th>
                  <th className="px-3 py-2.5 text-right font-medium">Positive</th>
                  <th className="px-3 py-2.5 text-right font-medium">Booked</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1f1f23]">
                {a.angles.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-zinc-500">No enrolled leads yet.</td></tr>
                ) : (
                  a.angles.map((r) => (
                    <tr key={r.angle}>
                      <td className="px-4 py-2.5 font-medium text-zinc-200">{r.angle}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-zinc-400">{r.enrolled}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-zinc-400">{pct(r.replied, r.enrolled)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-emerald-300">{r.positive}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-emerald-200">{r.booked}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader title="Campaign performance" subtitle="Synced from Instantly every 4 minutes" />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[420px] text-left text-xs">
              <thead className="border-b border-[#1f1f23] text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Campaign</th>
                  <th className="px-3 py-2.5 text-right font-medium">Sent</th>
                  <th className="px-3 py-2.5 text-right font-medium">Open %</th>
                  <th className="px-3 py-2.5 text-right font-medium">Reply %</th>
                  <th className="px-3 py-2.5 text-right font-medium">Bounce %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1f1f23]">
                {a.campaigns.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-zinc-500">No campaigns mapped yet.</td></tr>
                ) : (
                  a.campaigns.map((c) => (
                    <tr key={c.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-zinc-200">{c.name}</div>
                        <Pill className={STATUS_STYLE[c.status] || STATUS_STYLE.ACTIVE}>{c.status}</Pill>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-zinc-400">{c.sent}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-zinc-400">{pct(c.opens, c.sent)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-zinc-400">{pct(c.replies, c.sent)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-zinc-400">{pct(c.bounces, c.sent)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </div>
  );
}
