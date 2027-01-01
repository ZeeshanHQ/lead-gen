"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Award,
  PhoneCall,
  CalendarCheck,
  Clock,
  Flame,
  Target,
  ArrowRight,
  AlertCircle,
  TrendingUp,
  MapPin,
  RefreshCw,
} from "lucide-react";
import {
  buildCallEvents,
  computeFunnel,
  type AuditCallInput,
  type FunnelLead,
  type FunnelMeetingInput,
  type FunnelMember,
  type Timeframe,
} from "@/server/domain/funnel-analytics";
import {
  CALLER_TIMEZONE,
  CALLER_TZ_LABEL,
  US_TZ_GROUPS,
  formatClock,
  formatHour12,
  wallClock,
} from "@/server/domain/call-time";
import { cn } from "@/lib/utils";

interface CallerPerformanceViewProps {
  callerId: string;
  callerName: string;
  marketName: string;
  leads: FunnelLead[];
  auditInputs: AuditCallInput[];
  structuredMeetings: FunnelMeetingInput[];
  isOwnerPreview?: boolean;
  previewCallers?: Array<{ id: string; name: string }>;
}

const TIMEFRAMES: Array<{ id: Timeframe; label: string }> = [
  { id: "ALL", label: "Lifetime" },
  { id: "TODAY", label: "Today" },
  { id: "YESTERDAY", label: "Yesterday" },
  { id: "LAST_7_DAYS", label: "7d" },
  { id: "LAST_30_DAYS", label: "30d" },
];

export function CallerPerformanceView({
  callerId,
  callerName,
  marketName,
  leads,
  auditInputs,
  structuredMeetings,
  isOwnerPreview = false,
  previewCallers = [],
}: CallerPerformanceViewProps) {
  const router = useRouter();
  const [timeframe, setTimeframe] = useState<Timeframe>("ALL");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  const members: FunnelMember[] = useMemo(
    () => [{ id: callerId, name: callerName, email: "", title: "Cold Caller" }],
    [callerId, callerName]
  );

  const rawEvents = useMemo(
    () => buildCallEvents(leads, auditInputs, members, nowMs),
    [leads, auditInputs, members, nowMs]
  );

  const todayStats = useMemo(
    () =>
      computeFunnel(
        leads,
        rawEvents,
        members,
        { scope: callerId, timeframe: "TODAY", nowMs },
        structuredMeetings
      ),
    [leads, rawEvents, members, callerId, nowMs, structuredMeetings]
  );

  const activeStats = useMemo(
    () =>
      computeFunnel(
        leads,
        rawEvents,
        members,
        { scope: callerId, timeframe, nowMs },
        structuredMeetings
      ),
    [leads, rawEvents, members, callerId, timeframe, nowMs, structuredMeetings]
  );

  const rule100Dials = todayStats.dial.total;
  const rule100Pct = Math.min(100, Math.round((rule100Dials / 100) * 100));
  const funnelMax = Math.max(...activeStats.stages.map((s) => s.count), 1);
  const dailyMax = Math.max(...activeStats.daily.map((d) => d.dials), 1);

  const bestCallerPktWindow = useMemo(() => {
    const hours = activeStats.timing.callerHours || [];
    let best: { startHour: number; endHour: number; dials: number; rate: number } | null = null;
    for (let h = 0; h < 23; h++) {
      const a = hours[h];
      const b = hours[h + 1];
      if (!a || !b) continue;
      const dials = a.dials + b.dials;
      if (dials < 8) continue;
      const human = a.human + b.human;
      const rate = Math.round((human / dials) * 100);
      if (!best || rate > best.rate || (rate === best.rate && dials > best.dials)) {
        best = { startHour: h, endHour: (h + 2) % 24, dials, rate };
      }
    }
    return best;
  }, [activeStats.timing.callerHours]);

  const handleRefresh = () => {
    setRefreshing(true);
    router.refresh();
    setTimeout(() => setRefreshing(false), 600);
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-5 px-4 py-5 sm:px-6 lg:px-8 pb-16">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-[#1f1f23] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
              <Award className="h-5 w-5 text-emerald-400" />
              My Performance
            </h1>
            <span className="rounded-full border border-[#27272a] bg-[#111114] px-2.5 py-0.5 text-[11px] font-semibold text-zinc-300">
              {callerName}
            </span>
            <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
              {marketName}
            </span>
            {isOwnerPreview && (
              <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                Owner Preview
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Your personal dialing funnel, daily Rule of 100 progress, and best local pickup windows.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isOwnerPreview && previewCallers.length > 0 && (
            <select
              value={callerId}
              onChange={(e) => router.push(`/analytics?callerId=${encodeURIComponent(e.target.value)}`)}
              className="rounded-lg border border-[#27272a] bg-[#111114] px-2.5 py-1.5 text-xs font-semibold text-zinc-200 focus:outline-none"
            >
              {previewCallers.map((c) => (
                <option key={c.id} value={c.id}>
                  Preview: {c.name}
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1 rounded-lg border border-[#27272a] bg-[#0c0c0e] p-1">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf.id}
                type="button"
                onClick={() => setTimeframe(tf.id)}
                className={cn(
                  "rounded-md px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer",
                  timeframe === tf.id
                    ? "bg-zinc-800 text-white"
                    : "text-zinc-500 hover:text-zinc-200"
                )}
              >
                {tf.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleRefresh}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#27272a] bg-[#111114] px-2.5 py-1.5 text-xs font-semibold text-zinc-300 hover:bg-[#18181b] cursor-pointer"
            title="Refresh stats"
          >
            <RefreshCw className={cn("h-3.5 w-3.5 text-emerald-400", refreshing && "animate-spin")} />
          </button>

          <Link
            href="/caller"
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-black transition hover:bg-emerald-400"
          >
            <PhoneCall className="h-3.5 w-3.5" />
            <span>Open Calling Cockpit</span>
          </Link>
        </div>
      </div>

      {/* Top 5 Caller KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {/* Rule of 100 Today */}
        <div className="col-span-2 lg:col-span-1 rounded-xl border border-amber-500/25 bg-[#0c0c0e] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-amber-300">
            <span>Rule of 100 (Today)</span>
            <Flame className="h-3.5 w-3.5" />
          </div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-2xl font-bold tabular-nums text-white">{rule100Dials}</span>
            <span className="text-xs text-zinc-500">/ 100 dials</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#1f1f23]">
            <div
              className={rule100Pct >= 100 ? "h-full bg-emerald-400" : "h-full bg-amber-400"}
              style={{ width: `${Math.max(rule100Dials > 0 ? 4 : 0, rule100Pct)}%` }}
            />
          </div>
          <div className="mt-1.5 text-[11px] text-zinc-500">
            {rule100Dials >= 100 ? "Daily target complete" : `${100 - rule100Dials} left today`}
          </div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Dials Logged
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-white">
            {activeStats.dial.total.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {activeStats.dial.dialedLeads} unique leads · {activeStats.dial.avgAttempts} avg tries
          </div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Pick Rate
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-sky-300">
            {activeStats.dial.pickRate}%
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {activeStats.dial.human} human pickups
          </div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            Owner Connects
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-300">
            {activeStats.dial.owner}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {activeStats.dial.ownerRate}% of pickups
          </div>
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4">
          <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-zinc-500">
            <span>Meetings Booked</span>
            <CalendarCheck className="h-3.5 w-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-emerald-200">
            {activeStats.dial.meetings}
          </div>
          <div className="mt-1 text-[11px] text-zinc-500">
            {activeStats.dial.meetingShowRate !== null
              ? `${activeStats.dial.meetingShowRate}% show rate (${activeStats.dial.meetingsAttended} held)`
              : `${activeStats.dial.historicalMeetingEvents} lifetime events`}
          </div>
        </div>
      </div>

      {/* Main 2-Column Grid: Funnel + Action Queue */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        <div className="lg:col-span-3 rounded-xl border border-[#1f1f23] bg-[#0c0c0e]">
          <div className="border-b border-[#1f1f23] px-4 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Target className="h-4 w-4 text-emerald-400" />
              <span className="text-sm font-semibold text-white">Your Conversion Funnel</span>
            </div>
            <span className="text-[11px] text-zinc-500">
              Pool: {activeStats.totalPool} assigned leads
            </span>
          </div>
          <div className="space-y-3.5 p-4">
            {activeStats.stages.map((st) => {
              const width = funnelMax > 0 ? Math.max(st.count > 0 ? 3 : 0, (st.count / funnelMax) * 100) : 0;
              return (
                <div key={st.id}>
                  <div className="mb-1 flex items-baseline justify-between text-xs">
                    <div>
                      <span className="font-medium text-zinc-200">{st.label}</span>
                      <span className="ml-2 text-[11px] text-zinc-500">{st.description}</span>
                    </div>
                    <span className="tabular-nums text-zinc-300 shrink-0">
                      <strong className="text-white">{st.count}</strong>
                      {st.id !== "POOL" && (
                        <span className="ml-1.5 text-zinc-500">({st.stepPct}%)</span>
                      )}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[#1f1f23]">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${width}%`, backgroundColor: st.hex }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Actionable Recovery Queue */}
        <div className="lg:col-span-2 rounded-xl border border-[#1f1f23] bg-[#0c0c0e] flex flex-col justify-between">
          <div>
            <div className="border-b border-[#1f1f23] px-4 py-3 flex items-center gap-2">
              <AlertCircle className="h-4 w-4 text-amber-400" />
              <span className="text-sm font-semibold text-white">Action Items (Jump Straight In)</span>
            </div>
            <div className="divide-y divide-[#1f1f23]">
              {[
                {
                  label: "Overdue Callbacks",
                  count: activeStats.followUps.overdue,
                  href: "/caller",
                  tone: activeStats.followUps.overdue > 0 ? "text-rose-300" : "text-zinc-400",
                },
                {
                  label: "Scheduled Callbacks",
                  count: activeStats.followUps.scheduled,
                  href: "/caller",
                  tone: "text-amber-300",
                },
                {
                  label: "Untouched Fresh Leads",
                  count: activeStats.statusCounts.UNTOUCHED || 0,
                  href: "/caller?status=UNTOUCHED",
                  tone: "text-emerald-300",
                },
                {
                  label: "No-Answer Retries",
                  count: activeStats.statusCounts.NO_ANSWER || 0,
                  href: "/caller?status=NO_ANSWER",
                  tone: "text-sky-300",
                },
                {
                  label: "Connected (Need Follow-Up)",
                  count: activeStats.followUps.ownerNoNextStep,
                  href: "/caller?status=CONNECTED",
                  tone: activeStats.followUps.ownerNoNextStep > 0 ? "text-amber-200" : "text-zinc-400",
                },
              ].map((item) => (
                <Link
                  key={item.label}
                  href={item.href}
                  className="flex items-center justify-between px-4 py-3 text-xs transition hover:bg-[#111114]"
                >
                  <span className="text-zinc-300 font-medium">{item.label}</span>
                  <div className="flex items-center gap-2">
                    <span className={cn("font-bold tabular-nums", item.tone)}>{item.count}</span>
                    <ArrowRight className="h-3.5 w-3.5 text-zinc-600" />
                  </div>
                </Link>
              ))}
            </div>
          </div>
          <div className="border-t border-[#1f1f23] px-4 py-2.5 text-[11px] text-zinc-500 flex items-center justify-between">
            <span>Local shift time ({CALLER_TZ_LABEL})</span>
            <span className="font-mono text-zinc-300">{formatClock(nowMs, CALLER_TIMEZONE)}</span>
          </div>
        </div>
      </div>

      {/* Bottom Row: Timezones + 14-Day Velocity */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4 space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Clock className="h-4 w-4 text-sky-400" />
              <span>Best Calling Windows &amp; US Timezones</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {activeStats.timing.golden && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  US Local Best: {formatHour12(activeStats.timing.golden.startHour)}–{formatHour12(activeStats.timing.golden.endHour)} ({activeStats.timing.golden.rate}% pick)
                </span>
              )}
              {bestCallerPktWindow && (
                <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-sky-300">
                  Your PKT Best: {formatHour12(bestCallerPktWindow.startHour)}–{formatHour12(bestCallerPktWindow.endHour)} ({bestCallerPktWindow.rate}% pick)
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {US_TZ_GROUPS.map((grp) => {
              const { hour } = wallClock(nowMs, grp.iana);
              const inPrime = (hour >= 8 && hour <= 11) || (hour >= 13 && hour <= 16);
              const zoneCount =
                activeStats.timing.zoneLeads.find((z) => z.groupId === grp.id)?.total ?? 0;
              return (
                <Link
                  key={grp.id}
                  href={`/caller?tz=${grp.id}`}
                  className="rounded-lg border border-[#27272a] bg-[#111114] p-3 text-xs transition hover:border-emerald-500/40"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white flex items-center gap-1">
                      <MapPin className="h-3 w-3 text-zinc-500" />
                      {grp.id}
                    </span>
                    <span
                      className={cn(
                        "h-2 w-2 rounded-full",
                        inPrime ? "bg-emerald-400" : "bg-zinc-600"
                      )}
                    />
                  </div>
                  <div className="mt-1 font-mono text-zinc-300">{formatClock(nowMs, grp.iana)}</div>
                  <div className="mt-1 text-[11px] text-zinc-500">{zoneCount} leads</div>
                </Link>
              );
            })}
          </div>
          {!activeStats.timing.golden && (
            <p className="text-[11px] text-zinc-500">
              Best local pickup window unlocks automatically after 8+ dials in an hour block.
            </p>
          )}
        </div>

        <div className="rounded-xl border border-[#1f1f23] bg-[#0c0c0e] p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <TrendingUp className="h-4 w-4 text-emerald-400" />
              <span>14-Day Daily Calling Activity</span>
            </div>
            <span className="text-[11px] text-zinc-500">Dials vs Pickups</span>
          </div>
          <div className="flex h-32 items-end gap-1.5">
            {activeStats.daily.map((d) => (
              <div
                key={d.dayKey}
                className="flex h-full flex-1 flex-col justify-end gap-0.5"
                title={`${d.dayLabel}: ${d.dials} dials, ${d.human} pickups, ${d.meetings} booked`}
              >
                <div
                  className="w-full rounded-sm bg-emerald-400/85"
                  style={{
                    height: `${(d.human / dailyMax) * 55}%`,
                    minHeight: d.human > 0 ? 3 : 0,
                  }}
                />
                <div
                  className="w-full rounded-sm bg-zinc-700"
                  style={{
                    height: `${(Math.max(0, d.dials - d.human) / dailyMax) * 90}%`,
                    minHeight: d.dials > 0 ? 3 : 0,
                  }}
                />
              </div>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-zinc-500">
            <span>{activeStats.daily[0]?.dayLabel || ""}</span>
            <span className="flex gap-3">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-zinc-700" />
                Dials
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-emerald-400/85" />
                Pickups
              </span>
            </span>
            <span>{activeStats.daily[activeStats.daily.length - 1]?.dayLabel || "Today"}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
