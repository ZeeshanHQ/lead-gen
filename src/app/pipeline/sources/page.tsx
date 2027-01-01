import { BarChart3, Building2, DollarSign, PhoneCall, Mail, CalendarCheck } from "lucide-react";
import { loadHormoziAttribution, requirePipelinePageContext } from "../_data";

export const dynamic = "force-dynamic";

function pct(n: number, d: number): string {
  if (!d || d <= 0) return "—";
  return `${Math.round((n / d) * 100)}%`;
}

function prettyProvider(p: string): string {
  const k = p.toLowerCase();
  if (k === "tavily_web" || k === "tavily_search") return "Tavily Web Search";
  if (k === "apollo") return "Apollo B2B";
  if (k === "csv") return "CSV Import";
  if (k === "manual_entry") return "Manual Entry";
  if (k === "url_list") return "URL List";
  return p.replace(/_/g, " ").replace(/^\w|\s\w/g, (c) => c.toUpperCase());
}

export default async function PipelineSourcesPage() {
  const { db } = await requirePipelinePageContext();
  const { byNiche, bySource } = await loadHormoziAttribution(db);

  const totalRevenueUsd = byNiche.reduce((s, r) => s + r.closedWonUsd, 0);
  const totalWon = byNiche.reduce((s, r) => s + r.closedWonCount, 0);
  const totalBooked = byNiche.reduce((s, r) => s + r.meetingsBooked, 0);
  const totalAttended = byNiche.reduce((s, r) => s + r.meetingsAttended, 0);
  const totalDials = byNiche.reduce((s, r) => s + r.dialsLogged, 0);
  const totalEmails = byNiche.reduce((s, r) => s + r.emailsSent, 0);

  return (
    <div className="space-y-5">
      {/* Lifetime Cross-Channel KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-500">
            <span>Lifetime Dials</span>
            <PhoneCall className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {totalDials.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">Across all calling niches</div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-500">
            <span>Emails Sent</span>
            <Mail className="h-3.5 w-3.5 text-violet-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white tabular-nums">
            {totalEmails.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">Instantly campaign sends</div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-500">
            <span>Meetings Booked</span>
            <CalendarCheck className="h-3.5 w-3.5 text-sky-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-sky-300 tabular-nums">{totalBooked}</div>
          <div className="mt-1 text-[11px] text-zinc-500">
            Show rate: {pct(totalAttended, totalBooked)} ({totalAttended} attended)
          </div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-500">
            <span>Closed Won</span>
            <BarChart3 className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-emerald-300 tabular-nums">{totalWon}</div>
          <div className="mt-1 text-[11px] text-zinc-500">Lifetime closed deals</div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-zinc-500">
            <span>Closed Revenue</span>
            <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-emerald-200 tabular-nums">
            ${totalRevenueUsd.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">Verified CRM deal value</div>
        </div>
      </div>

      {/* Multi-Niche Comparison */}
      <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] overflow-hidden">
        <div className="border-b border-[#1f1f23] px-4 py-3 flex items-center gap-2">
          <Building2 className="h-4 w-4 text-emerald-400" />
          <div>
            <div className="text-sm font-semibold text-white">Lifetime Multi-Niche Comparison</div>
            <div className="text-xs text-zinc-500">
              End-to-end funnel across every active niche (CRM Leads → Touches → Connects/Replies → Booked → Won $)
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className="border-b border-[#1f1f23] text-[10px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-4 py-3 font-medium">Niche</th>
                <th className="px-3 py-3 text-right font-medium">CRM Leads</th>
                <th className="px-3 py-3 text-right font-medium">Dials</th>
                <th className="px-3 py-3 text-right font-medium">Connected</th>
                <th className="px-3 py-3 text-right font-medium">Emails Sent</th>
                <th className="px-3 py-3 text-right font-medium">Email Replies</th>
                <th className="px-3 py-3 text-right font-medium">Booked</th>
                <th className="px-3 py-3 text-right font-medium">Won</th>
                <th className="px-4 py-3 text-right font-medium">Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f1f23]">
              {byNiche.map((row) => (
                <tr key={row.marketId} className="hover:bg-[#111114]">
                  <td className="px-4 py-3 font-semibold text-white">{row.marketName}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-zinc-300">
                    {row.crmLeads.toLocaleString()}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-zinc-300">
                    {row.dialsLogged.toLocaleString()}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-emerald-300">
                    {row.connectedLeads}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-zinc-300">
                    {row.emailsSent.toLocaleString()}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-amber-300">
                    {row.emailReplies}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-sky-300">
                    {row.meetingsBooked}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-emerald-300">
                    {row.closedWonCount}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums font-bold text-emerald-200">
                    ${row.closedWonUsd.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Lead Source ROI Attribution */}
      <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] overflow-hidden">
        <div className="border-b border-[#1f1f23] px-4 py-3 flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-sky-400" />
          <div>
            <div className="text-sm font-semibold text-white">Lead Source Attribution</div>
            <div className="text-xs text-zinc-500">
              Which discovery source produces connected owners, booked meetings, and revenue
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-[#1f1f23] text-[10px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-4 py-3 font-medium">Source</th>
                <th className="px-3 py-3 text-right font-medium">Total Discovered</th>
                <th className="px-3 py-3 text-right font-medium">CRM Qualified</th>
                <th className="px-3 py-3 text-right font-medium">Connected</th>
                <th className="px-3 py-3 text-right font-medium">Connect %</th>
                <th className="px-3 py-3 text-right font-medium">Booked</th>
                <th className="px-4 py-3 text-right font-medium">Closed Revenue</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f1f23]">
              {bySource.map((s) => (
                <tr key={s.provider} className="hover:bg-[#111114]">
                  <td className="px-4 py-3 font-semibold text-white">{prettyProvider(s.provider)}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-zinc-400">
                    {s.totalLeads.toLocaleString()}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-zinc-200">
                    {s.crmLeads.toLocaleString()}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-emerald-300">
                    {s.connectedLeads}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-zinc-300">
                    {pct(s.connectedLeads, s.crmLeads)}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-sky-300">
                    {s.meetingsBooked}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums font-bold text-emerald-200">
                    ${s.closedWonUsd.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
