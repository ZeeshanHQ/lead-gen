"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { Search, Inbox, Flame } from "lucide-react";
import type { EmailWorkspaceData } from "../email-types";
import {
  Card,
  EmptyState,
  inputCls,
  Pill,
  prettyStatus,
  SENTIMENT_STYLE,
  STATUS_STYLE,
  timeAgo,
} from "../email-ui";

const FILTERS = ["ALL", "ACTIVE", "PAUSED_REPLIED", "BOOKED", "UNSUBSCRIBED", "BOUNCED"] as const;

export function SequencesView({ data }: { data: EmailWorkspaceData }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("ALL");
  const [query, setQuery] = useState("");

  const counts = useMemo(() => {
    const m: Record<string, number> = { ALL: data.enrollments.length };
    for (const e of data.enrollments) m[e.status] = (m[e.status] || 0) + 1;
    return m;
  }, [data.enrollments]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.enrollments.filter((e) => {
      if (filter !== "ALL" && e.status !== filter) return false;
      if (!q) return true;
      return (
        e.companyName.toLowerCase().includes(q) ||
        e.recipientEmail.toLowerCase().includes(q) ||
        (e.recipientName || "").toLowerCase().includes(q)
      );
    });
  }, [data.enrollments, filter, query]);

  if (data.enrollments.length === 0) {
    return (
      <EmptyState
        icon={<Inbox className="h-5 w-5" />}
        title="No leads in sequences yet"
        body="Push verified leads from the Campaigns tab. Every enrolled lead appears here with live status, engagement, and the reason a sequence stopped."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={
                filter === f
                  ? "shrink-0 rounded-full border border-zinc-600 bg-zinc-800 px-3 py-1 text-[11px] font-semibold text-white cursor-pointer"
                  : "shrink-0 rounded-full border border-[#27272a] bg-[#0c0c0e] px-3 py-1 text-[11px] font-semibold text-zinc-500 hover:text-zinc-200 cursor-pointer"
              }
            >
              {f === "ALL" ? "All" : prettyStatus(f)}
              <span className="ml-1.5 text-zinc-500">{counts[f] || 0}</span>
            </button>
          ))}
        </div>
        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-600" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search company or email"
            className={inputCls + " pl-8"}
          />
        </div>
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="border-b border-[#1f1f23] text-[10px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-4 py-3 font-medium">Lead</th>
                <th className="px-4 py-3 font-medium">Angle</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Engagement</th>
                <th className="px-4 py-3 font-medium">Last activity</th>
                <th className="px-4 py-3 font-medium">Why it stopped</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f1f23]">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-zinc-500">
                    No leads match this filter.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="transition-colors hover:bg-[#111114]">
                    <td className="px-4 py-3">
                      <Link
                        href={`/company/${r.companyId}`}
                        className="font-semibold text-zinc-100 hover:text-emerald-300"
                      >
                        {r.companyName}
                      </Link>
                      <div className="text-[11px] text-zinc-500">{r.recipientEmail}</div>
                    </td>
                    <td className="px-4 py-3 text-zinc-400">{r.offerAngle || "Default"}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Pill className={STATUS_STYLE[r.status] || STATUS_STYLE.ACTIVE}>
                          {prettyStatus(r.status)}
                        </Pill>
                        {r.replySentiment !== "NONE" && (
                          <Pill className={SENTIMENT_STYLE[r.replySentiment] || SENTIMENT_STYLE.NONE}>
                            {prettyStatus(r.replySentiment)}
                          </Pill>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-zinc-400">
                      <span className="tabular-nums">
                        {r.openCount} opens · {r.clickCount} clicks
                      </span>
                      {r.isHotBoosted && (
                        <span className="ml-2 inline-flex items-center gap-0.5 text-amber-300">
                          <Flame className="h-3 w-3" /> Hot
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-zinc-500">{timeAgo(r.lastEventAt || r.enrolledAt)}</td>
                    <td className="px-4 py-3 text-zinc-500">{r.pauseReason || "Running"}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
