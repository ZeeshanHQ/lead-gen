"use client";

import React, { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { LeadRow } from "@/server/repo/queue";
import type { TeamMember } from "@/server/domain/team";
import {
  CALL_STATUS_DEFS,
  type CallStatusKey,
} from "@/server/domain/call-outcomes";
import {
  EMAIL_PIPELINE_ORDER,
  EMAIL_STAGE_DEFS,
} from "@/server/domain/email-outreach";
import {
  CALLER_TIMEZONE,
  CALLER_TZ_LABEL,
  US_TZ_GROUPS,
  formatClock,
  formatHour12,
  wallClock,
} from "@/server/domain/call-time";
import {
  buildCallEvents,
  computeEmailFunnel,
  computeFunnel,
  type AuditCallInput,
  type FunnelLead,
  type FunnelMeetingInput,
  type FunnelMember,
  type Timeframe,
} from "@/server/domain/funnel-analytics";
import {
  PhoneCall,
  Mail,
  Users,
  CalendarCheck,
  Clock,
  Target,
  TrendingUp,
  Briefcase,
  CheckCircle2,
  UserX,
  ArrowUpRight,
  ExternalLink,
  ShieldCheck,
  AlertTriangle,
} from "lucide-react";

export interface CallAuditEntry {
  id: string;
  actor: string;
  companyId?: string | null;
  callOutcome: string;
  notes?: string;
  createdAt: string;
}

export interface ChannelBundleProp {
  marketId: string;
  marketKey: string;
  marketName: string;
  leads: LeadRow[];
  callEvents: CallAuditEntry[];
  structuredMeetings: FunnelMeetingInput[];
}

interface SalesFunnelClientProps {
  leads: LeadRow[];
  teamCallers: TeamMember[];
  callEvents?: CallAuditEntry[];
  structuredMeetings?: FunnelMeetingInput[];
  callingBundle?: ChannelBundleProp | null;
  emailBundle?: ChannelBundleProp | null;
  marketKey?: string;
  marketCategory?: string;
  marketName: string;
  tenantName: string;
  isOwner: boolean;
  activeMemberId?: string;
  activeMemberName?: string;
  forcedTab?: SimpleTab;
}

type SimpleTab = "OVERVIEW" | "TEAM" | "TIMING";
type ChannelMode = "CALLING" | "EMAIL";

function adaptLeads(leads: LeadRow[]): FunnelLead[] {
  return leads.map((l) => ({
    id: l.id,
    name: l.name,
    state: l.state,
    status: l.status,
    notes: l.notes,
    facts: l.facts,
    icpScore: l.icpScore,
    assignedMemberId: l.assignedMemberId || null,
    createdAtMs: l.createdAt ? new Date(l.createdAt).getTime() : null,
    updatedAtMs: l.updatedAt ? new Date(l.updatedAt).getTime() : null,
    qualificationStatus: l.qualificationStatus || null,
    dealStage: l.dealStage || null,
    dealValueUsd: l.dealValueUsd || null,
  }));
}

function adaptAudits(callEvents: CallAuditEntry[]): AuditCallInput[] {
  return callEvents.map((evt) => ({
    id: evt.id,
    actor: evt.actor,
    companyId: evt.companyId || null,
    callOutcome: evt.callOutcome,
    notes: evt.notes || "",
    createdAtMs: new Date(evt.createdAt).getTime(),
  }));
}

const CALL_STATUS_ORDER: CallStatusKey[] = [
  "UNTOUCHED",
  "NO_ANSWER",
  "CALL_COMPLETED",
  "GATEKEEPER_BLOCKED",
  "CONNECTED",
  "EMAIL_REQUESTED",
  "MEETING_BOOKED",
  "NOT_INTERESTED",
  "WRONG_NUMBER",
];

export function SalesFunnelClient({
  leads,
  teamCallers,
  callEvents = [],
  structuredMeetings = [],
  callingBundle = null,
  emailBundle = null,
  marketKey = "",
  marketCategory = "",
  marketName,
  tenantName,
  isOwner,
  activeMemberId,
  activeMemberName,
  forcedTab,
}: SalesFunnelClientProps) {
  const router = useRouter();
  const isDefaultEmail =
    marketKey === "product_marketing" || marketCategory === "product_marketing";

  const [channelMode, setChannelMode] = useState<ChannelMode>(
    isDefaultEmail ? "EMAIL" : "CALLING"
  );
  const [selectedRepId, setSelectedRepId] = useState<string>(() =>
    isOwner ? "ALL" : activeMemberId || "ALL"
  );
  const [timeframe, setTimeframe] = useState<Timeframe>("ALL");
  const [activeTab, setActiveTab] = useState<SimpleTab>(forcedTab || "OVERVIEW");
  const effectiveTab: SimpleTab = forcedTab || activeTab;
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [hourlyTzMode, setHourlyTzMode] = useState<"PROSPECT" | "CALLER">("PROSPECT");

  useEffect(() => {
    setChannelMode(isDefaultEmail ? "EMAIL" : "CALLING");
  }, [isDefaultEmail]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 10000);
    const refreshTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        router.refresh();
      }
    }, 20000);
    return () => {
      clearInterval(timer);
      clearInterval(refreshTimer);
    };
  }, [router]);

  const canSwitchChannels = isOwner && Boolean(callingBundle) && Boolean(emailBundle);

  // Strict data isolation: pick the exact isolated dataset for the chosen channel
  const activeDataset = useMemo(() => {
    if (channelMode === "EMAIL" && emailBundle) {
      return emailBundle;
    }
    if (channelMode === "CALLING" && callingBundle) {
      return callingBundle;
    }
    return {
      marketId: "",
      marketKey,
      marketName,
      leads,
      callEvents,
      structuredMeetings,
    };
  }, [
    channelMode,
    emailBundle,
    callingBundle,
    marketKey,
    marketName,
    leads,
    callEvents,
    structuredMeetings,
  ]);

  const funnelMembers: FunnelMember[] = useMemo(
    () =>
      teamCallers.map((m) => ({
        id: m.id,
        name: m.name,
        email: m.email,
        title: m.title || (channelMode === "EMAIL" ? "Email Marketer" : "Sales Caller"),
      })),
    [teamCallers, channelMode]
  );

  const funnelLeads = useMemo(
    () => adaptLeads(activeDataset.leads),
    [activeDataset.leads]
  );
  const auditInputs = useMemo(
    () => adaptAudits(activeDataset.callEvents),
    [activeDataset.callEvents]
  );
  const rawEvents = useMemo(
    () => buildCallEvents(funnelLeads, auditInputs, funnelMembers, nowMs),
    [funnelLeads, auditInputs, funnelMembers, nowMs]
  );

  const effectiveScope = isOwner ? selectedRepId : activeMemberId || "ALL";

  const callingResult = useMemo(() => {
    if (channelMode !== "CALLING") return null;
    return computeFunnel(
      funnelLeads,
      rawEvents,
      funnelMembers,
      { scope: effectiveScope, timeframe, nowMs },
      activeDataset.structuredMeetings
    );
  }, [
    channelMode,
    funnelLeads,
    rawEvents,
    funnelMembers,
    effectiveScope,
    timeframe,
    nowMs,
    activeDataset.structuredMeetings,
  ]);

  const emailResult = useMemo(() => {
    if (channelMode !== "EMAIL") return null;
    return computeEmailFunnel(
      funnelLeads,
      rawEvents,
      funnelMembers,
      { scope: effectiveScope, timeframe, nowMs },
      activeDataset.structuredMeetings
    );
  }, [
    channelMode,
    funnelLeads,
    rawEvents,
    funnelMembers,
    effectiveScope,
    timeframe,
    nowMs,
    activeDataset.structuredMeetings,
  ]);

  // Filter team dropdown to relevant reps for the active channel when owner views
  const selectableTeamMembers = useMemo(() => {
    if (channelMode === "EMAIL") {
      return teamCallers.filter(
        (m) =>
          /email|marketing/i.test(m.title || "") ||
          m.allowedNicheIds.includes(activeDataset.marketId) ||
          m.allowedNicheIds.includes("product_marketing") ||
          activeDataset.leads.some((l) => l.assignedMemberId === m.id)
      );
    }
    return teamCallers.filter(
      (m) =>
        m.role === "CALLER" ||
        activeDataset.leads.some((l) => l.assignedMemberId === m.id)
    );
  }, [channelMode, teamCallers, activeDataset]);

  // Reset rep selection if switching channels leaves an irrelevant rep selected
  const handleChannelChange = (next: ChannelMode) => {
    setChannelMode(next);
    setSelectedRepId("ALL");
    setActiveTab("OVERVIEW");
  };

  return (
    <div className="space-y-5 max-w-7xl mx-auto px-2 sm:px-4 py-4 pb-16">
      {/* HEADER BAR */}
      <div className="rounded-2xl border border-zinc-800/90 bg-[#101014] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-bold uppercase tracking-wider border ${
                  channelMode === "EMAIL"
                    ? "border-violet-500/40 bg-violet-500/15 text-violet-300"
                    : "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    channelMode === "EMAIL" ? "bg-violet-400" : "bg-emerald-400"
                  }`}
                />
                {channelMode === "EMAIL" ? "Email Marketing Funnel" : "Cold Calling Funnel"}
              </span>
              <span className="text-zinc-600">•</span>
              <span className="text-zinc-300 font-semibold">{activeDataset.marketName}</span>
              <span className="text-zinc-600">•</span>
              <span className="inline-flex items-center gap-1 text-emerald-400/90 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                CRM 100% Exact Sync
              </span>
            </div>

            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              {channelMode === "EMAIL"
                ? "Email Outreach & Demo Tracker"
                : isOwner
                ? "Cold Calling Funnel & Meeting Tracker"
                : `My Calling Performance (${activeMemberName || "Caller"})`}
            </h1>
            <p className="text-xs text-zinc-400">
              {channelMode === "EMAIL"
                ? `Tracked strictly from ${tenantName} Email CRM records — zero cold-calling data mixed.`
                : `Every lead status and meeting count reconciles 1:1 with CRM records (${activeDataset.callEvents.length} lifetime audit logs loaded).`}
            </p>
          </div>

          {/* CONTROLS: CHANNEL SWITCH + REP FILTER + TIMEFRAME */}
          <div className="flex flex-wrap items-center gap-2">
            {canSwitchChannels && (
              <div className="inline-flex items-center rounded-xl border border-zinc-800 bg-[#09090c] p-1">
                <button
                  type="button"
                  onClick={() => handleChannelChange("CALLING")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                    channelMode === "CALLING"
                      ? "bg-emerald-500 text-zinc-950 shadow-sm"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  <PhoneCall className="w-3.5 h-3.5" />
                  <span>Cold Calling</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleChannelChange("EMAIL")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                    channelMode === "EMAIL"
                      ? "bg-violet-500 text-white shadow-sm"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>Email Marketing</span>
                </button>
              </div>
            )}

            {isOwner && (
              <div className="flex items-center gap-1.5 bg-[#09090c] border border-zinc-800 rounded-xl px-2.5 py-1.5">
                <Users className="w-3.5 h-3.5 text-zinc-400" />
                <select
                  value={selectedRepId}
                  onChange={(e) => setSelectedRepId(e.target.value)}
                  className="bg-transparent text-xs text-zinc-200 font-semibold focus:outline-none cursor-pointer"
                >
                  <option value="ALL" className="bg-[#101014]">
                    All Team ({selectableTeamMembers.length})
                  </option>
                  <option value="UNASSIGNED" className="bg-[#101014]">
                    Unassigned
                  </option>
                  {selectableTeamMembers.map((m) => (
                    <option key={m.id} value={m.id} className="bg-[#101014]">
                      {m.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#09090c] border border-zinc-800 p-1">
              {(
                [
                  { id: "ALL", label: "Lifetime" },
                  { id: "TODAY", label: "Today" },
                  { id: "YESTERDAY", label: "Yesterday" },
                  { id: "LAST_7_DAYS", label: "7d" },
                  { id: "LAST_30_DAYS", label: "30d" },
                ] as const
              ).map((tf) => (
                <button
                  key={tf.id}
                  type="button"
                  onClick={() => setTimeframe(tf.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    timeframe === tf.id
                      ? "bg-white text-black font-bold"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* SIMPLE 3-TAB BAR (hidden when routed directly via dedicated /pipeline/* sub-pages) */}
        {!forcedTab && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-zinc-800/80">
            {[
              { id: "OVERVIEW" as const, label: "Overview & Funnel", icon: Target },
              {
                id: "TEAM" as const,
                label:
                  channelMode === "EMAIL"
                    ? "Email Team Leaderboard"
                    : "Caller Performance Leaderboard",
                icon: Users,
              },
              {
                id: "TIMING" as const,
                label:
                  channelMode === "EMAIL"
                    ? "Daily Email Velocity"
                    : "Calling Windows & Daily Trend",
                icon: Clock,
              },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = effectiveTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                    active
                      ? channelMode === "EMAIL"
                        ? "bg-violet-500/20 text-violet-200 border border-violet-500/40"
                        : "bg-zinc-800 text-white border border-zinc-700"
                      : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* =================================================================== */}
      {/* CHANNEL 1: COLD CALLING ANALYTICS                                   */}
      {/* =================================================================== */}
      {channelMode === "CALLING" && callingResult && (
        <>
          {/* 5 HONEST KPI CARDS */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <Link
              href="/caller"
              className="p-4 rounded-xl border border-zinc-800 bg-[#0b0c10] hover:border-zinc-600 transition"
            >
              <div className="text-[11px] font-semibold text-zinc-400 flex items-center justify-between">
                <span>Total CRM Leads</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-zinc-500" />
              </div>
              <div className="text-2xl font-black font-mono text-white mt-1">
                {callingResult.pool}
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                <span className="text-emerald-400 font-bold">
                  {callingResult.dial.dialedLeads} Called
                </span>{" "}
                • {Math.max(0, callingResult.pool - callingResult.dial.dialedLeads)} Uncalled
              </div>
            </Link>

            <div className="p-4 rounded-xl border border-zinc-800 bg-[#0b0c10]">
              <div className="text-[11px] font-semibold text-zinc-400">
                Total Dial Logs
              </div>
              <div className="text-2xl font-black font-mono text-white mt-1">
                {callingResult.dial.total}
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                Avg {callingResult.dial.avgAttempts} dials per called lead
              </div>
            </div>

            <div className="p-4 rounded-xl border border-zinc-800 bg-[#0b0c10]">
              <div className="text-[11px] font-semibold text-zinc-400">
                Human Answered
              </div>
              <div className="text-2xl font-black font-mono text-sky-400 mt-1">
                {callingResult.dial.human}
                <span className="text-xs font-bold text-zinc-400 ml-1.5">
                  ({callingResult.dial.pickRate}%)
                </span>
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                {callingResult.stages[3]?.count ?? 0} unique owner convos •{" "}
                {callingResult.statusCounts.GATEKEEPER_BLOCKED || 0} front desk
              </div>
            </div>

            <Link
              href="/caller?status=FOLLOW_UP"
              className={`p-4 rounded-xl border transition ${
                callingResult.followUps.overdue > 0
                  ? "border-rose-500/40 bg-rose-950/15 hover:border-rose-400/60"
                  : "border-zinc-800 bg-[#0b0c10] hover:border-zinc-600"
              }`}
            >
              <div className="text-[11px] font-semibold text-zinc-400 flex items-center justify-between">
                <span>Scheduled Callbacks</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-zinc-500" />
              </div>
              <div
                className={`text-2xl font-black font-mono mt-1 ${
                  callingResult.followUps.overdue > 0 ? "text-rose-400" : "text-white"
                }`}
              >
                {callingResult.followUps.scheduled}
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                {callingResult.followUps.overdue > 0 ? (
                  <span className="text-rose-400 font-bold">
                    {callingResult.followUps.overdue} Overdue
                  </span>
                ) : (
                  "0 Overdue"
                )}{" "}
                •{" "}
                {Math.max(
                  0,
                  callingResult.followUps.scheduled - callingResult.followUps.overdue
                )}{" "}
                Upcoming
              </div>
            </Link>

            <Link
              href="/caller?status=MEETING_BOOKED"
              className="p-4 rounded-xl border border-emerald-500/40 bg-[#091410] hover:border-emerald-400/70 transition"
            >
              <div className="text-[11px] font-bold text-emerald-400 flex items-center justify-between">
                <span>Meetings Booked (CRM)</span>
                <CalendarCheck className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="text-2xl font-black font-mono text-emerald-300 mt-1">
                {callingResult.statusCounts.MEETING_BOOKED}
              </div>
              <div className="text-[10px] text-zinc-300 mt-1 space-y-0.5">
                <div>
                  Show Rate:{" "}
                  <strong className="font-mono text-white">
                    {callingResult.dial.meetingShowRate === null
                      ? "Not tracked yet"
                      : `${callingResult.dial.meetingShowRate}%`}
                  </strong>{" "}
                  <span className="text-zinc-500">
                    ({callingResult.dial.meetingsAttended} held /{" "}
                    {callingResult.dial.meetingsNoShow} no-show)
                  </span>
                </div>
                {callingResult.dial.historicalMeetingEvents >
                  callingResult.statusCounts.MEETING_BOOKED && (
                  <div className="text-[10px] text-amber-300/80">
                    {callingResult.dial.historicalMeetingEvents} booking events logged all-time (
                    {callingResult.dial.historicalMeetingEvents -
                      callingResult.statusCounts.MEETING_BOOKED}{" "}
                    later moved/reset)
                  </div>
                )}
              </div>
            </Link>
          </div>

          {effectiveTab === "OVERVIEW" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* LEFT: 5-STEP CONVERSION FUNNEL */}
                <div className="lg:col-span-7 rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-4">
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      5-Step Lead Funnel (100% CRM Reconciled)
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Unique leads at each current stage. Every drop-off links straight to CRM.
                    </p>
                  </div>

                  <div className="space-y-3">
                    {callingResult.stages.map((st, idx) => (
                      <div
                        key={st.id}
                        className="rounded-xl border border-zinc-800/80 bg-[#09090c] p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: st.hex }}
                            />
                            <div>
                              <span className="text-xs font-bold text-white">
                                {idx + 1}. {st.label}
                              </span>
                              <p className="text-[10px] text-zinc-500">{st.description}</p>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-lg font-black font-mono text-white">
                              {st.count}
                            </span>
                            <span className="ml-1.5 text-[11px] font-mono text-zinc-400">
                              ({st.pctOfPool}%)
                            </span>
                          </div>
                        </div>

                        <div className="h-2 w-full rounded-full bg-zinc-900 overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{
                              width: `${Math.min(100, Math.max(st.count > 0 ? 2 : 0, st.pctOfPool))}%`,
                              backgroundColor: st.hex,
                            }}
                          />
                        </div>

                        {st.leaks.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {st.leaks.map((leak) => (
                              <Link
                                key={leak.key}
                                href={`/caller?status=${leak.crmFilter || "ALL"}`}
                                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 hover:bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300 transition"
                              >
                                <span className={`h-1.5 w-1.5 rounded-full ${CALL_STATUS_DEFS[leak.colorKey].dot}`} />
                                <span>
                                  {leak.count} {leak.label}
                                </span>
                                <ArrowUpRight className="w-2.5 h-2.5 text-zinc-500" />
                              </Link>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* RIGHT: EXACT STATUS LEDGER + MEETING ATTENDANCE */}
                <div className="lg:col-span-5 space-y-4">
                  <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white">
                        Exact CRM Status Breakdown
                      </h2>
                      <span className="text-[11px] font-mono text-emerald-400 font-bold">
                        Sum ={" "}
                        {CALL_STATUS_ORDER.reduce(
                          (acc, k) => acc + (callingResult.statusCounts[k] || 0),
                          0
                        )}{" "}
                        / {callingResult.pool}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-400">
                      Every lead sits in exactly one current bucket — zero double counting.
                    </p>

                    <div className="divide-y divide-zinc-800/70">
                      {CALL_STATUS_ORDER.map((key) => {
                        const def = CALL_STATUS_DEFS[key];
                        const count = callingResult.statusCounts[key] || 0;
                        const pctVal =
                          callingResult.pool > 0
                            ? Math.round((count / callingResult.pool) * 100)
                            : 0;
                        return (
                          <Link
                            key={key}
                            href={`/caller?status=${key}`}
                            className="flex items-center justify-between py-2 text-xs hover:bg-zinc-900/40 px-1.5 rounded transition"
                          >
                            <div className="flex items-center gap-2">
                              <span className={`h-2 w-2 rounded-full ${def.dot}`} />
                              <span className="text-zinc-200 font-medium">{def.label}</span>
                            </div>
                            <div className="flex items-center gap-2 font-mono">
                              <span className="font-bold text-white">{count}</span>
                              <span className="text-[10px] text-zinc-500 w-9 text-right">
                                {pctVal}%
                              </span>
                            </div>
                          </Link>
                        );
                      })}
                    </div>
                  </div>

                  {/* MEETING ATTENDANCE & NO-SHOW TRACKER */}
                  <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <CalendarCheck className="w-4 h-4 text-emerald-400" />
                        <span>Meeting Attendance &amp; No-Show</span>
                      </h2>
                      <span className="text-xs font-mono font-bold text-zinc-300">
                        Show Rate:{" "}
                        {callingResult.dial.meetingShowRate === null
                          ? "—"
                          : `${callingResult.dial.meetingShowRate}%`}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg border border-zinc-800 bg-[#09090c] p-2.5">
                        <div className="text-lg font-black font-mono text-amber-300">
                          {callingResult.dial.meetingsScheduledPending}
                        </div>
                        <div className="text-[10px] text-zinc-400">Upcoming</div>
                      </div>
                      <div className="rounded-lg border border-zinc-800 bg-[#09090c] p-2.5">
                        <div className="text-lg font-black font-mono text-emerald-400">
                          {callingResult.dial.meetingsAttended}
                        </div>
                        <div className="text-[10px] text-zinc-400 flex items-center justify-center gap-1">
                          <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                          <span>Held</span>
                        </div>
                      </div>
                      <div className="rounded-lg border border-zinc-800 bg-[#09090c] p-2.5">
                        <div className="text-lg font-black font-mono text-rose-400">
                          {callingResult.dial.meetingsNoShow}
                        </div>
                        <div className="text-[10px] text-zinc-400 flex items-center justify-center gap-1">
                          <UserX className="w-3 h-3 text-rose-400" />
                          <span>No-Show</span>
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] text-zinc-500">
                      Mark Attended or No-Show inside any CRM card&apos;s{" "}
                      <strong className="text-zinc-300">Manage / Track Meeting</strong> modal to recover missed meetings automatically.
                    </p>
                  </div>
                </div>
              </div>

              {/* COMMERCIAL DEAL PIPELINE */}
              <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Briefcase className="w-4 h-4 text-cyan-400" />
                    <h2 className="text-sm font-bold text-white">Deal Pipeline Sync</h2>
                    <span className="text-xs font-mono text-cyan-300">
                      ({callingResult.activeDealCount} Active •{" "}
                      {callingResult.totalDealValueUsd > 0
                        ? `$${callingResult.totalDealValueUsd.toLocaleString()}`
                        : "$0 / Unset"}
                      )
                    </span>
                  </div>
                  <Link
                    href="/pipeline"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-cyan-300 hover:underline"
                  >
                    <span>Open Kanban Board</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
                  {[
                    { label: "Discovery Scheduled", val: callingResult.dealStageCounts.MEETING_BOOKED, cls: "text-blue-400" },
                    { label: "Discovery Held", val: callingResult.dealStageCounts.DISCOVERY, cls: "text-cyan-400" },
                    { label: "Proposal Sent", val: callingResult.dealStageCounts.PROPOSAL, cls: "text-amber-400" },
                    { label: "Negotiation", val: callingResult.dealStageCounts.NEGOTIATION, cls: "text-purple-400" },
                    { label: "Closed Won", val: callingResult.dealStageCounts.CLOSED_WON, cls: "text-emerald-400" },
                    { label: "Closed Lost", val: callingResult.dealStageCounts.CLOSED_LOST, cls: "text-rose-400" },
                  ].map((s) => (
                    <div key={s.label} className="rounded-lg border border-zinc-800 bg-[#09090c] p-2.5">
                      <div className="text-[10px] text-zinc-400 truncate">{s.label}</div>
                      <div className={`text-xl font-black font-mono mt-0.5 ${s.cls}`}>
                        {s.val}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {effectiveTab === "TEAM" && (
            <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] overflow-hidden">
              <div className="p-4 border-b border-zinc-800">
                <h2 className="text-sm font-bold text-white">
                  Cold Caller Performance Leaderboard
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Active CRM Meetings shows live booked leads assigned to each caller; Dials &amp; Pick Rate reflect logged call events in timeframe.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#09090c] text-zinc-400 border-b border-zinc-800 uppercase text-[10px] font-bold">
                    <tr>
                      <th className="px-4 py-3">Caller</th>
                      <th className="px-3 py-3">Assigned</th>
                      <th className="px-3 py-3">Untouched</th>
                      <th className="px-3 py-3">Dials Logged</th>
                      <th className="px-3 py-3">Pick Rate</th>
                      <th className="px-3 py-3">Owner Talks</th>
                      <th className="px-3 py-3">Overdue F/U</th>
                      <th className="px-4 py-3 text-right">Active CRM Meetings</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60 font-mono">
                    {callingResult.callers.map((c) => (
                      <tr key={c.id} className="hover:bg-zinc-900/40">
                        <td className="px-4 py-3 font-sans">
                          <div className="font-bold text-white">{c.name}</div>
                          <div className="text-[10px] text-zinc-500">{c.title}</div>
                        </td>
                        <td className="px-3 py-3 text-zinc-300">{c.assignedLeads}</td>
                        <td className="px-3 py-3 text-zinc-400">{c.untouchedLeft}</td>
                        <td className="px-3 py-3 font-bold text-white">{c.dials}</td>
                        <td className="px-3 py-3 text-sky-300 font-bold">{c.pickRate}%</td>
                        <td className="px-3 py-3 text-indigo-300">{c.owner}</td>
                        <td className="px-3 py-3">
                          {c.overdueFollowUps > 0 ? (
                            <span className="text-rose-400 font-bold">{c.overdueFollowUps}</span>
                          ) : (
                            <span className="text-zinc-500">0</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span className="font-black text-emerald-400">{c.activeMeetings}</span>
                          {c.meetings !== c.activeMeetings && (
                            <span className="block text-[10px] text-zinc-500">
                              ({c.meetings} call logs)
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {effectiveTab === "TIMING" && (
            <div className="space-y-4">
              {/* LIVE CLOCKS */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="p-3 rounded-xl border border-zinc-800 bg-[#0b0c10]">
                  <div className="text-[10px] font-bold uppercase text-emerald-400">
                    Caller Shift ({CALLER_TZ_LABEL})
                  </div>
                  <div className="text-base font-black font-mono text-white mt-1">
                    {formatClock(nowMs, CALLER_TIMEZONE)}
                  </div>
                </div>
                {US_TZ_GROUPS.slice(0, 4).map((grp) => {
                  const clock = formatClock(nowMs, grp.iana);
                  const { hour } = wallClock(nowMs, grp.iana);
                  const isGolden = (hour >= 8 && hour < 10) || (hour >= 16 && hour < 18);
                  const isOpen = hour >= 9 && hour < 17;
                  return (
                    <Link
                      key={grp.id}
                      href={`/caller?tz=${grp.id}`}
                      className={`p-3 rounded-xl border transition ${
                        isGolden
                          ? "border-amber-500/40 bg-amber-950/20"
                          : isOpen
                          ? "border-sky-500/30 bg-sky-950/15"
                          : "border-zinc-800 bg-[#0b0c10]"
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] font-bold text-zinc-400">
                        <span>US {grp.id}</span>
                        <span>{isGolden ? "Golden" : isOpen ? "Open" : "Closed"}</span>
                      </div>
                      <div className="text-base font-black font-mono text-white mt-1">{clock}</div>
                    </Link>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-white">Hourly Answer Rate</h2>
                    <div className="flex items-center gap-1 rounded-lg bg-[#09090c] border border-zinc-800 p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setHourlyTzMode("PROSPECT")}
                        className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                          hourlyTzMode === "PROSPECT" ? "bg-zinc-800 text-white" : "text-zinc-400"
                        }`}
                      >
                        US Local
                      </button>
                      <button
                        type="button"
                        onClick={() => setHourlyTzMode("CALLER")}
                        className={`px-2 py-0.5 rounded font-semibold cursor-pointer ${
                          hourlyTzMode === "CALLER" ? "bg-zinc-800 text-white" : "text-zinc-400"
                        }`}
                      >
                        PKT Shift
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {(hourlyTzMode === "PROSPECT"
                      ? callingResult.timing.prospectHours
                      : callingResult.timing.callerHours
                    )
                      .filter((h) => h.hour >= 7 && h.hour <= 20)
                      .map((slot) => (
                        <div
                          key={slot.hour}
                          className="p-2.5 rounded-lg border border-zinc-800 bg-[#09090c] text-xs"
                        >
                          <div className="font-mono text-zinc-400 text-[10px]">
                            {formatHour12(slot.hour)}
                          </div>
                          <div className="text-base font-black font-mono text-white mt-0.5">
                            {slot.rate}%
                          </div>
                          <div className="text-[10px] text-zinc-500">
                            {slot.dials} dials • {slot.human} ans
                          </div>
                        </div>
                      ))}
                  </div>
                </div>

                <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
                  <h2 className="text-sm font-bold text-white">14-Day Daily Calling Activity</h2>
                  <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                    {callingResult.daily.map((d) => (
                      <div
                        key={d.dayKey}
                        className="flex items-center justify-between rounded-lg border border-zinc-800 bg-[#09090c] px-3 py-2 text-xs font-mono"
                      >
                        <span className="font-bold text-zinc-200">{d.dayLabel}</span>
                        <div className="flex items-center gap-3">
                          <span className="text-zinc-400">{d.dials} dials</span>
                          <span className="text-sky-300">{d.human} ans</span>
                          <span className="text-emerald-400 font-bold">{d.meetings} booked</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* =================================================================== */}
      {/* CHANNEL 2: EMAIL MARKETING ANALYTICS (STRICTLY ISOLATED)            */}
      {/* =================================================================== */}
      {channelMode === "EMAIL" && emailResult && (
        <>
          {/* 5 HONEST EMAIL KPI CARDS */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <Link
              href="/caller"
              className="p-4 rounded-xl border border-violet-500/25 bg-[#0e0c15] hover:border-violet-400/50 transition"
            >
              <div className="text-[11px] font-semibold text-zinc-400 flex items-center justify-between">
                <span>Email CRM Leads</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-zinc-500" />
              </div>
              <div className="text-2xl font-black font-mono text-white mt-1">
                {emailResult.pool}
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                <span className="text-violet-300 font-bold">
                  {emailResult.activity.emailedLeads} Emailed
                </span>{" "}
                • {emailResult.activity.untouchedLeads} Not Emailed
              </div>
            </Link>

            <div className="p-4 rounded-xl border border-zinc-800 bg-[#0b0c10]">
              <div className="text-[11px] font-semibold text-zinc-400">
                Email Touchpoints Logged
              </div>
              <div className="text-2xl font-black font-mono text-white mt-1">
                {emailResult.activity.totalLogged}
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                {emailResult.activity.bouncedLeads} Bounced •{" "}
                {emailResult.activity.declinedLeads} Not Interested
              </div>
            </div>

            <div className="p-4 rounded-xl border border-zinc-800 bg-[#0b0c10]">
              <div className="text-[11px] font-semibold text-zinc-400">
                Prospect Replies
              </div>
              <div className="text-2xl font-black font-mono text-sky-400 mt-1">
                {emailResult.activity.repliedLeads}
                <span className="text-xs font-bold text-zinc-400 ml-1.5">
                  ({emailResult.activity.replyRate}%)
                </span>
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                {emailResult.activity.interestedLeads} Interested / Wants Info
              </div>
            </div>

            <div
              className={`p-4 rounded-xl border ${
                emailResult.followUps.overdue > 0
                  ? "border-rose-500/40 bg-rose-950/15"
                  : "border-zinc-800 bg-[#0b0c10]"
              }`}
            >
              <div className="text-[11px] font-semibold text-zinc-400">
                Email Follow-Ups Due
              </div>
              <div
                className={`text-2xl font-black font-mono mt-1 ${
                  emailResult.followUps.overdue > 0 ? "text-rose-400" : "text-white"
                }`}
              >
                {emailResult.followUps.scheduled}
              </div>
              <div className="text-[11px] text-zinc-400 mt-1">
                {emailResult.followUps.overdue} Overdue •{" "}
                {Math.max(
                  0,
                  emailResult.followUps.scheduled - emailResult.followUps.overdue
                )}{" "}
                Upcoming
              </div>
            </div>

            <div className="p-4 rounded-xl border border-emerald-500/40 bg-[#091410]">
              <div className="text-[11px] font-bold text-emerald-400 flex items-center justify-between">
                <span>Demos Booked (CRM)</span>
                <CalendarCheck className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="text-2xl font-black font-mono text-emerald-300 mt-1">
                {emailResult.meetings.activeBooked}
              </div>
              <div className="text-[10px] text-zinc-300 mt-1 space-y-0.5">
                <div>
                  Show Rate:{" "}
                  <strong className="font-mono text-white">
                    {emailResult.meetings.showRate === null
                      ? "Not tracked yet"
                      : `${emailResult.meetings.showRate}%`}
                  </strong>{" "}
                  <span className="text-zinc-500">
                    ({emailResult.meetings.attended} held / {emailResult.meetings.noShow} no-show)
                  </span>
                </div>
                {emailResult.activity.historicalDemoEvents >
                  emailResult.meetings.activeBooked && (
                  <div className="text-[10px] text-amber-300/80">
                    {emailResult.activity.historicalDemoEvents} demo logs all-time (
                    {emailResult.activity.historicalDemoEvents -
                      emailResult.meetings.activeBooked}{" "}
                    later moved/reset)
                  </div>
                )}
              </div>
            </div>
          </div>

          {effectiveTab === "OVERVIEW" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-4">
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      5-Step Email Marketing Funnel
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Strict progression from verified Email CRM leads to Demo Booked.
                    </p>
                  </div>

                  <div className="space-y-3">
                    {emailResult.stages.map((st, idx) => (
                      <div
                        key={st.id}
                        className="rounded-xl border border-zinc-800/80 bg-[#09090c] p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${st.hex}`} />
                            <div>
                              <span className="text-xs font-bold text-white">
                                {idx + 1}. {st.label}
                              </span>
                              <p className="text-[10px] text-zinc-500">{st.description}</p>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="text-lg font-black font-mono text-white">
                              {st.count}
                            </span>
                            <span className="ml-1.5 text-[11px] font-mono text-zinc-400">
                              ({st.pctOfPool}%)
                            </span>
                          </div>
                        </div>
                        <div className="h-2 w-full rounded-full bg-zinc-900 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${st.hex}`}
                            style={{
                              width: `${Math.min(100, Math.max(st.count > 0 ? 2 : 0, st.pctOfPool))}%`,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-5 space-y-4">
                  <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white">
                        Exact Email CRM Stage Breakdown
                      </h2>
                      <span className="text-[11px] font-mono text-violet-300 font-bold">
                        Sum ={" "}
                        {EMAIL_PIPELINE_ORDER.reduce(
                          (acc, k) => acc + (emailResult.stageCounts[k] || 0),
                          0
                        )}{" "}
                        / {emailResult.pool}
                      </span>
                    </div>
                    <div className="divide-y divide-zinc-800/70">
                      {EMAIL_PIPELINE_ORDER.map((key) => {
                        const def = EMAIL_STAGE_DEFS[key];
                        const count = emailResult.stageCounts[key] || 0;
                        const pctVal =
                          emailResult.pool > 0
                            ? Math.round((count / emailResult.pool) * 100)
                            : 0;
                        return (
                          <div
                            key={key}
                            className="flex items-center justify-between py-2 text-xs px-1"
                          >
                            <div className="flex items-center gap-2">
                              <span className={`h-2 w-2 rounded-full ${def.dot}`} />
                              <span className="text-zinc-200 font-medium">{def.label}</span>
                            </div>
                            <div className="flex items-center gap-2 font-mono">
                              <span className="font-bold text-white">{count}</span>
                              <span className="text-[10px] text-zinc-500 w-9 text-right">
                                {pctVal}%
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <CalendarCheck className="w-4 h-4 text-emerald-400" />
                        <span>Demo Attendance &amp; No-Show</span>
                      </h2>
                      <span className="text-xs font-mono font-bold text-zinc-300">
                        Show Rate:{" "}
                        {emailResult.meetings.showRate === null
                          ? "—"
                          : `${emailResult.meetings.showRate}%`}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-lg border border-zinc-800 bg-[#09090c] p-2.5">
                        <div className="text-lg font-black font-mono text-amber-300">
                          {emailResult.meetings.scheduledPending}
                        </div>
                        <div className="text-[10px] text-zinc-400">Upcoming</div>
                      </div>
                      <div className="rounded-lg border border-zinc-800 bg-[#09090c] p-2.5">
                        <div className="text-lg font-black font-mono text-emerald-400">
                          {emailResult.meetings.attended}
                        </div>
                        <div className="text-[10px] text-zinc-400">Held</div>
                      </div>
                      <div className="rounded-lg border border-zinc-800 bg-[#09090c] p-2.5">
                        <div className="text-lg font-black font-mono text-rose-400">
                          {emailResult.meetings.noShow}
                        </div>
                        <div className="text-[10px] text-zinc-400">No-Show</div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {effectiveTab === "TEAM" && (
            <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] overflow-hidden">
              <div className="p-4 border-b border-zinc-800">
                <h2 className="text-sm font-bold text-white">
                  Product Marketing Email Rep Leaderboard
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Isolated metrics for Email Outreach reps (assigned email leads, touches, replies, and booked demos).
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#09090c] text-zinc-400 border-b border-zinc-800 uppercase text-[10px] font-bold">
                    <tr>
                      <th className="px-4 py-3">Rep</th>
                      <th className="px-3 py-3">Assigned</th>
                      <th className="px-3 py-3">Not Emailed</th>
                      <th className="px-3 py-3">Emailed Leads</th>
                      <th className="px-3 py-3">Emails Logged</th>
                      <th className="px-3 py-3">Replies (Rate)</th>
                      <th className="px-3 py-3">Interested</th>
                      <th className="px-3 py-3">Overdue F/U</th>
                      <th className="px-4 py-3 text-right">Demos Booked</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60 font-mono">
                    {emailResult.reps.map((r) => (
                      <tr key={r.id} className="hover:bg-zinc-900/40">
                        <td className="px-4 py-3 font-sans">
                          <div className="font-bold text-white">{r.name}</div>
                          <div className="text-[10px] text-zinc-500">{r.title}</div>
                        </td>
                        <td className="px-3 py-3 text-zinc-300">{r.assignedLeads}</td>
                        <td className="px-3 py-3 text-zinc-400">{r.untouchedLeft}</td>
                        <td className="px-3 py-3 text-violet-300 font-bold">{r.emailedLeads}</td>
                        <td className="px-3 py-3 text-white">{r.emailsLogged}</td>
                        <td className="px-3 py-3 text-sky-300 font-bold">
                          {r.repliedLeads} ({r.replyRate}%)
                        </td>
                        <td className="px-3 py-3 text-indigo-300">{r.interestedLeads}</td>
                        <td className="px-3 py-3">
                          {r.overdueFollowUps > 0 ? (
                            <span className="text-rose-400 font-bold">{r.overdueFollowUps}</span>
                          ) : (
                            <span className="text-zinc-500">0</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-black text-emerald-400">
                          {r.activeDemosBooked}
                        </td>
                      </tr>
                    ))}
                    {emailResult.reps.length === 0 && (
                      <tr>
                        <td colSpan={9} className="px-4 py-8 text-center text-zinc-500 font-sans">
                          No assigned Email Marketing leads yet. Assign leads inside Product Marketing CRM.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {effectiveTab === "TIMING" && (
            <div className="rounded-2xl border border-zinc-800/80 bg-[#101014] p-5 space-y-3">
              <h2 className="text-sm font-bold text-white">
                14-Day Daily Email Outreach Velocity
              </h2>
              <div className="space-y-1.5">
                {emailResult.daily.map((d) => (
                  <div
                    key={d.dayKey}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-[#09090c] px-3 py-2 text-xs font-mono"
                  >
                    <span className="font-bold text-zinc-200">{d.dayLabel}</span>
                    <div className="flex items-center gap-3">
                      <span className="text-violet-300">{d.logged} logged</span>
                      <span className="text-sky-300">{d.replied} replies</span>
                      <span className="text-emerald-400 font-bold">{d.demos} demos</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Fallback Warning if channel has zero dataset */}
      {((channelMode === "CALLING" && !callingResult) ||
        (channelMode === "EMAIL" && !emailResult)) && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 p-5 flex items-center gap-3 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>No leads loaded for this channel yet. Switch niche or approve leads to track funnel metrics.</span>
        </div>
      )}
    </div>
  );
}
