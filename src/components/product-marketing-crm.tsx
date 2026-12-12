"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Globe,
  LayoutGrid,
  Mail,
  MailCheck,
  MapPin,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Upload,
  User,
  Users,
  X,
} from "lucide-react";
import type { CallerLeadView } from "@/server/repo/caller";
import { ROLE_PRESETS, type TeamMember } from "@/server/domain/team";
import {
  resolveSmartFieldValue,
  type NicheSmartField,
} from "@/server/domain/niche-fields";
import {
  buildPresetFollowUpIso,
  formatFollowUpLabel,
  stripFollowUpTagFromNotes,
} from "@/components/crm-lead-sheet";
import {
  classifyLeadDate,
  matchLeadSearchQuery,
} from "@/components/crm-date-utils";
import {
  buildOutreachDraft,
  deriveEmailStage,
  EMAIL_OUTCOME_ORDER,
  EMAIL_STAGE_DEFS,
  EMAIL_TERMINAL_STAGES,
  emailizeNotes,
  type EmailStageKey,
} from "@/server/domain/email-outreach";
import type { CallLogSubmitData } from "@/components/call-log-modal";

export interface ProductMarketingCrmProps {
  queue: CallerLeadView[];
  nicheName: string;
  marketId?: string;
  verticalMarkets: Array<{ id: string; key: string; name: string; count: number }>;
  onSwitchMarket: (marketId: string) => Promise<void>;
  activeMember?: TeamMember | null;
  activeActorName: string;
  teamMembers: TeamMember[];
  isOwner: boolean;
  canManageSettings: boolean;
  canEditContacts: boolean;
  canDiscover: boolean;
  canImport: boolean;
  canExport: boolean;
  smartFields: NicheSmartField[];
  onSmartFieldChange: (lead: CallerLeadView, field: NicheSmartField, value: string) => void;
  onAssignLead: (companyId: string, memberId: string) => void;
  onAssignSelected: (companyIds: string[], memberId: string) => Promise<boolean>;
  assignPendingId: string | null;
  onAutoDistribute: () => void;
  distributePending: boolean;
  onBulkAssign: (callerId: string, count: number) => void;
  onOpenAddLead: () => void;
  onOpenAddColumn: () => void;
  onOpenImport: () => void;
  onOpenEditLead: (lead: CallerLeadView) => void;
  onOpenFollowUp: (lead: CallerLeadView) => void;
  onOpenBookDemo: (lead: CallerLeadView) => void;
  onResetLead: (lead: CallerLeadView) => void;
  onLogOutcome: (lead: CallerLeadView, data: CallLogSubmitData) => void;
}

type PmViewMode = "CARDS" | "TABLE";
type PmFilterKey =
  | "ALL"
  | "NEW"
  | "EMAILED"
  | "FOLLOW_UP"
  | "REPLIED"
  | "INTERESTED"
  | "DEMO_BOOKED"
  | "CLOSED_OUT";

export function ProductMarketingCrm({
  queue,
  nicheName,
  marketId,
  verticalMarkets,
  onSwitchMarket,
  activeMember,
  activeActorName,
  teamMembers,
  isOwner,
  canManageSettings,
  canEditContacts,
  canDiscover,
  canImport,
  canExport,
  smartFields,
  onSmartFieldChange,
  onAssignLead,
  onAssignSelected,
  assignPendingId,
  onAutoDistribute,
  distributePending,
  onBulkAssign,
  onOpenAddLead,
  onOpenAddColumn,
  onOpenImport,
  onOpenEditLead,
  onOpenFollowUp,
  onOpenBookDemo,
  onResetLead,
  onLogOutcome,
}: ProductMarketingCrmProps) {
  const [viewMode, setViewMode] = useState<PmViewMode>(() => {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem("pm_crm_view_mode");
      if (saved === "TABLE" || saved === "CARDS") return saved;
    }
    return "CARDS";
  });
  const [stageFilter, setStageFilter] = useState<PmFilterKey>("ALL");
  const [memberFilter, setMemberFilter] = useState<string>("ALL");
  const [dateFilter, setDateFilter] = useState<"ALL" | "TODAY" | "YESTERDAY" | "OLDER">("ALL");
  const [search, setSearch] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [switchingToId, setSwitchingToId] = useState<string | null>(null);
  const [expandedIntelId, setExpandedIntelId] = useState<string | null>(null);
  const [expandedNotesIds, setExpandedNotesIds] = useState<Record<string, boolean>>({});
  const [visibleCount, setVisibleCount] = useState(50);

  // Hand-picked multi-select (Owner): choose any leads and assign them to anyone
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectAssignTo, setSelectAssignTo] = useState("");
  const [selectPending, setSelectPending] = useState(false);
  const toggleSelected = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // Bulk assign state for Owner
  const [bulkMemberId, setBulkMemberId] = useState("");
  const [bulkCount, setBulkCount] = useState(20);

  // Email Outcome Modal state
  const [outcomeTarget, setOutcomeTarget] = useState<CallerLeadView | null>(null);
  const [chosenStage, setChosenStage] = useState<EmailStageKey>("EMAILED");
  const [outcomeEmailInput, setOutcomeEmailInput] = useState("");
  const [outcomeNotesInput, setOutcomeNotesInput] = useState("");
  const [outcomeFollowUpInput, setOutcomeFollowUpInput] = useState("");

  const handleChangeView = (next: PmViewMode) => {
    setViewMode(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem("pm_crm_view_mode", next);
    }
  };

  const copyText = (text: string, key: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  const activeLeads = useMemo(
    () => queue.filter((l) => l.status !== "REJECTED"),
    [queue]
  );

  const memberScopedLeads = useMemo(() => {
    if (!canManageSettings || memberFilter === "ALL") return activeLeads;
    if (memberFilter === "UNASSIGNED") {
      return activeLeads.filter((l) => !l.assignedMemberId);
    }
    return activeLeads.filter((l) => l.assignedMemberId === memberFilter);
  }, [activeLeads, canManageSettings, memberFilter]);

  const counts = useMemo(() => {
    let newCount = 0;
    let emailedCount = 0;
    let followUpCount = 0;
    let repliedCount = 0;
    let interestedCount = 0;
    let demoCount = 0;
    let closedOutCount = 0;
    let todayCount = 0;
    let yesterdayCount = 0;
    let olderCount = 0;

    for (const lead of memberScopedLeads) {
      const st = deriveEmailStage(lead).key;
      if (st === "NEW") newCount++;
      if (st === "EMAILED" || st === "NO_REPLY") emailedCount++;
      if (Boolean(lead.nextFollowUp) || st === "NO_REPLY") followUpCount++;
      if (st === "REPLIED") repliedCount++;
      if (st === "INTERESTED") interestedCount++;
      if (st === "DEMO_BOOKED") demoCount++;
      if (st === "BAD_EMAIL" || st === "NOT_INTERESTED") closedOutCount++;

      const d = classifyLeadDate(lead);
      if (d.category === "TODAY") todayCount++;
      else if (d.category === "YESTERDAY") yesterdayCount++;
      else olderCount++;
    }

    const total = memberScopedLeads.length;
    const touched = total - newCount;
    const unassigned = activeLeads.filter((l) => !l.assignedMemberId).length;

    return {
      total,
      newCount,
      touched,
      emailedCount,
      followUpCount,
      repliedCount,
      interestedCount,
      demoCount,
      closedOutCount,
      todayCount,
      yesterdayCount,
      olderCount,
      unassigned,
    };
  }, [memberScopedLeads, activeLeads]);

  const filteredLeads = useMemo(() => {
    return memberScopedLeads.filter((lead) => {
      const stage = deriveEmailStage(lead).key;
      if (stageFilter === "NEW" && stage !== "NEW") return false;
      if (stageFilter === "EMAILED" && stage !== "EMAILED" && stage !== "NO_REPLY") return false;
      if (stageFilter === "FOLLOW_UP" && !lead.nextFollowUp && stage !== "NO_REPLY") return false;
      if (stageFilter === "REPLIED" && stage !== "REPLIED") return false;
      if (stageFilter === "INTERESTED" && stage !== "INTERESTED") return false;
      if (stageFilter === "DEMO_BOOKED" && stage !== "DEMO_BOOKED") return false;
      if (
        stageFilter === "CLOSED_OUT" &&
        stage !== "NOT_INTERESTED" &&
        stage !== "BAD_EMAIL"
      ) {
        return false;
      }

      if (dateFilter !== "ALL") {
        const d = classifyLeadDate(lead);
        if (dateFilter === "TODAY" && d.category !== "TODAY") return false;
        if (dateFilter === "YESTERDAY" && d.category !== "YESTERDAY") return false;
        if (dateFilter === "OLDER" && (d.category === "TODAY" || d.category === "YESTERDAY")) {
          return false;
        }
      }

      if (!search.trim()) return true;
      return matchLeadSearchQuery(lead, search);
    });
  }, [memberScopedLeads, stageFilter, dateFilter, search]);

  const displayedLeads = useMemo(
    () => filteredLeads.slice(0, visibleCount),
    [filteredLeads, visibleCount]
  );

  const openOutcomeModal = (lead: CallerLeadView, preselect?: EmailStageKey) => {
    const current = deriveEmailStage(lead).key;
    const initialStage: EmailStageKey =
      preselect || (current === "NEW" ? "EMAILED" : current);
    setOutcomeTarget(lead);
    setChosenStage(initialStage);
    setOutcomeEmailInput(lead.bestContact?.email || "");
    setOutcomeNotesInput("");
    setOutcomeFollowUpInput(
      EMAIL_TERMINAL_STAGES.has(initialStage)
        ? ""
        : lead.nextFollowUp || buildPresetFollowUpIso("TWO_DAYS")
    );
  };

  const submitOutcomeModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!outcomeTarget) return;
    const def = EMAIL_STAGE_DEFS[chosenStage];
    const storedOutcome = def.storedOutcome ?? "CALL_COMPLETED";
    const isTerminal = EMAIL_TERMINAL_STAGES.has(chosenStage);
    const noteBody =
      outcomeNotesInput.trim() || `Email outreach status updated: ${def.label}`;

    onLogOutcome(outcomeTarget, {
      outcome: storedOutcome,
      callerNotes: noteBody,
      followUpDate: isTerminal ? "" : outcomeFollowUpInput.trim(),
      emailConfirmed: outcomeEmailInput.trim() || undefined,
      clientLogId: `pm_${outcomeTarget.companyId}_${Date.now()}`,
    });
    setOutcomeTarget(null);
  };

  const handleInlineStageSelect = (lead: CallerLeadView, nextStage: EmailStageKey) => {
    if (nextStage === "NEW") {
      onResetLead(lead);
      return;
    }
    const def = EMAIL_STAGE_DEFS[nextStage];
    const storedOutcome = def.storedOutcome ?? "CALL_COMPLETED";
    const isTerminal = EMAIL_TERMINAL_STAGES.has(nextStage);
    const autoFollowUp =
      !isTerminal && (nextStage === "EMAILED" || nextStage === "NO_REPLY")
        ? lead.nextFollowUp || buildPresetFollowUpIso("TWO_DAYS")
        : isTerminal
        ? ""
        : lead.nextFollowUp || "";

    onLogOutcome(lead, {
      outcome: storedOutcome,
      callerNotes: `Email stage updated to ${def.label}`,
      followUpDate: autoFollowUp,
      emailConfirmed: lead.bestContact?.email || undefined,
      clientLogId: `pm_inline_${lead.companyId}_${Date.now()}`,
    });
  };

  return (
    <div className="space-y-4">
      {/* Top Header — 100% Email-Native (Zero "Uncalled / Called" labels) */}
      <div className="rounded-2xl border border-violet-500/25 bg-gradient-to-b from-[#14121d] via-[#0c0b12] to-[#07070a] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12)] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {canManageSettings && verticalMarkets.length > 1 ? (
              <span className="inline-flex flex-wrap items-center gap-0.5 rounded-full bg-black/60 p-0.5 border border-white/10">
                {verticalMarkets.map((vm) => {
                  const isActiveVm = vm.id === marketId;
                  return (
                    <button
                      key={vm.id}
                      type="button"
                      disabled={Boolean(switchingToId)}
                      onClick={async () => {
                        if (isActiveVm || switchingToId) return;
                        setSwitchingToId(vm.id);
                        try {
                          await onSwitchMarket(vm.id);
                        } finally {
                          setSwitchingToId(null);
                        }
                      }}
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold transition cursor-pointer disabled:opacity-60 ${
                        isActiveVm
                          ? vm.key === "product_marketing"
                            ? "bg-violet-500 text-white shadow-sm"
                            : "bg-white text-black shadow-sm"
                          : "text-zinc-400 hover:text-white"
                      }`}
                    >
                      {switchingToId === vm.id ? "Switching..." : vm.name}
                    </button>
                  );
                })}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/30 bg-violet-500/10 px-2.5 py-0.5 text-[11px] text-violet-200 font-semibold">
                <Mail className="w-3 h-3 text-violet-400" />
                <span>{nicheName}</span>
              </span>
            )}

            <span className="inline-flex items-center rounded-md border border-white/[0.1] bg-white/[0.04] px-2.5 py-0.5 text-[11px] font-mono font-semibold text-white">
              {counts.total} Leads ({counts.newCount} Ready to Email &bull; {counts.touched} Contacted)
            </span>

            <span className="inline-flex items-center gap-1 rounded-md border border-violet-400/25 bg-violet-500/10 px-2 py-0.5 text-[10px] font-semibold text-violet-300">
              <MailCheck className="w-3 h-3" />
              <span>Email Outreach Workspace</span>
            </span>
          </div>

          <h1 className="text-lg font-bold text-white tracking-tight">
            {isOwner
              ? "Product Marketing — Email Outreach CRM"
              : `${activeMember?.name || activeActorName}'s Email Outreach CRM`}
          </h1>
        </div>

        {/* Right Controls: Cards <-> Table View Toggle (Available for Product Marketing Role AND Owner!) */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 rounded-full bg-[#07080b] border border-white/[0.12] text-xs shadow-sm">
            <button
              type="button"
              onClick={() => handleChangeView("CARDS")}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full font-bold transition cursor-pointer ${
                viewMode === "CARDS"
                  ? "bg-violet-500 text-white shadow-sm"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Email Cards</span>
            </button>
            <button
              type="button"
              onClick={() => handleChangeView("TABLE")}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full font-bold transition cursor-pointer ${
                viewMode === "TABLE"
                  ? "bg-white text-black shadow-sm"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Table View</span>
            </button>
          </div>

          {isOwner && marketId && (
            <>
              <button
                type="button"
                onClick={onOpenAddColumn}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 hover:bg-violet-500/20 text-violet-200 px-3 py-2 text-xs font-semibold transition"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Column</span>
              </button>
              <button
                type="button"
                onClick={onOpenAddLead}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-white px-3 py-2 text-xs font-semibold transition"
              >
                <Plus className="w-3.5 h-3.5 text-violet-400" />
                <span>Add Lead</span>
              </button>
            </>
          )}

          {canImport && (
            <button
              type="button"
              onClick={onOpenImport}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 px-3 py-2 text-xs font-semibold transition"
            >
              <Upload className="w-3.5 h-3.5 text-zinc-400" />
              <span>Import CSV</span>
            </button>
          )}

          {canManageSettings && counts.unassigned > 0 && (
            <button
              type="button"
              onClick={onAutoDistribute}
              disabled={distributePending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 text-white px-3.5 py-2 text-xs font-bold transition disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{distributePending ? "Assigning..." : "Auto-Assign Marketing"}</span>
            </button>
          )}

          {canDiscover && (
            <Link
              href="/discover"
              className="inline-flex items-center gap-1.5 rounded-lg bg-white hover:bg-zinc-200 text-black px-3.5 py-2 text-xs font-bold transition"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Find Leads</span>
            </Link>
          )}

          {canExport && (
            <a
              href="/api/export/csv"
              download
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <Download className="w-3.5 h-3.5 text-zinc-400" />
              <span>Export CSV</span>
            </a>
          )}
        </div>
      </div>

      {/* Owner Team Member Filter & Bulk Assignment Bar */}
      {canManageSettings && teamMembers.length > 0 ? (
        <div className="rounded-xl border border-zinc-800/80 bg-[#121215] p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-[11px] font-semibold text-zinc-400 mr-1 flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-violet-400" />
              <span>Marketing Team:</span>
            </span>
            <button
              type="button"
              onClick={() => setMemberFilter("ALL")}
              className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                memberFilter === "ALL"
                  ? "bg-white text-black"
                  : "bg-zinc-900 text-zinc-400 hover:text-white"
              }`}
            >
              All ({activeLeads.length})
            </button>
            {teamMembers.map((m) => {
              const cnt = activeLeads.filter((l) => l.assignedMemberId === m.id).length;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMemberFilter(m.id)}
                  className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                    memberFilter === m.id
                      ? "bg-violet-500 text-white"
                      : "bg-zinc-900 text-zinc-300 hover:text-white"
                  }`}
                >
                  {m.name} ({cnt})
                </button>
              );
            })}
            {counts.unassigned > 0 && (
              <button
                type="button"
                onClick={() => setMemberFilter("UNASSIGNED")}
                className={`px-2.5 py-1 rounded-lg font-semibold transition cursor-pointer ${
                  memberFilter === "UNASSIGNED"
                    ? "bg-amber-400 text-black"
                    : "bg-zinc-900 text-amber-300 hover:text-amber-200"
                }`}
              >
                Unassigned ({counts.unassigned})
              </button>
            )}
          </div>

          {counts.unassigned > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={bulkMemberId}
                onChange={(e) => setBulkMemberId(e.target.value)}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-white focus:outline-none"
              >
                <option value="">Assign unassigned leads to...</option>
                {teamMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({ROLE_PRESETS[m.role]?.shortLabel || m.role})
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                max={500}
                value={bulkCount}
                onChange={(e) => setBulkCount(Math.max(1, Number(e.target.value) || 1))}
                className="w-16 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-white text-center"
              />
              <button
                type="button"
                disabled={!bulkMemberId}
                onClick={() => {
                  if (bulkMemberId) onBulkAssign(bulkMemberId, bulkCount);
                }}
                className="px-3 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-white font-bold text-xs transition cursor-pointer"
              >
                Assign Batch
              </button>
            </div>
          )}
        </div>
      ) : (
        /* Personal Email Outreach KPI Strip for Product Marketing Member */
        <div className="rounded-xl border border-violet-500/25 bg-violet-950/15 p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-violet-400" />
            <div>
              <div className="text-xs font-bold text-white">
                Copy prospect email &rarr; send outreach from your inbox &rarr; log email outcome below
              </div>
              <div className="text-[11px] text-zinc-400">
                Switch anytime between <strong className="text-zinc-200">Email Cards</strong> and <strong className="text-zinc-200">Table View</strong> using the toggle above.
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-lg bg-[#09090b] border border-zinc-800 px-3 py-1.5 text-zinc-300">
              Ready to Email: <strong className="text-violet-300">{counts.newCount}</strong>
            </span>
            <span className="rounded-lg bg-[#09090b] border border-zinc-800 px-3 py-1.5 text-zinc-300">
              Emailed: <strong className="text-sky-300">{counts.emailedCount}</strong>
            </span>
            <span className="rounded-lg bg-[#09090b] border border-zinc-800 px-3 py-1.5 text-zinc-300">
              Follow-Ups: <strong className="text-amber-300">{counts.followUpCount}</strong>
            </span>
            <span className="rounded-lg bg-[#09090b] border border-zinc-800 px-3 py-1.5 text-zinc-300">
              Replied / Interested: <strong className="text-cyan-300">{counts.repliedCount + counts.interestedCount}</strong>
            </span>
            <span className="rounded-lg bg-[#09090b] border border-zinc-800 px-3 py-1.5 text-zinc-300">
              Demos Booked: <strong className="text-emerald-400">{counts.demoCount}</strong>
            </span>
          </div>
        </div>
      )}

      {/* Intake Batch Date Filter + Email Stage Filter Bar + Search */}
      <div className="rounded-xl border border-zinc-800/80 bg-[#121215] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 pb-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-[11px] uppercase tracking-wider text-zinc-500 font-semibold mr-1 flex items-center gap-1">
              <Calendar className="w-3.5 h-3.5 text-zinc-400" />
              <span>Batch:</span>
            </span>
            {(
              [
                { key: "ALL", label: `All (${counts.total})` },
                { key: "TODAY", label: `Today (${counts.todayCount})` },
                { key: "YESTERDAY", label: `Yesterday (${counts.yesterdayCount})` },
                ...(counts.olderCount > 0
                  ? [{ key: "OLDER" as const, label: `Earlier (${counts.olderCount})` }]
                  : []),
              ] as const
            ).map((b) => (
              <button
                key={b.key}
                type="button"
                onClick={() => setDateFilter(b.key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  dateFilter === b.key
                    ? "bg-zinc-200 text-black"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-white"
                }`}
              >
                {b.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="Search company, contact, email, website, notes..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-[#09090b] pl-8 pr-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:border-violet-500/60 focus:outline-none"
            />
          </div>
        </div>

        {/* Email Pipeline Stage Filter Chips */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: "ALL", label: `All Leads (${counts.total})` },
              { key: "NEW", label: `Ready to Email (${counts.newCount})` },
              { key: "EMAILED", label: `Emailed · Awaiting Reply (${counts.emailedCount})` },
              { key: "FOLLOW_UP", label: `Follow-Ups (${counts.followUpCount})` },
              { key: "REPLIED", label: `Replied (${counts.repliedCount})` },
              { key: "INTERESTED", label: `Interested (${counts.interestedCount})` },
              { key: "DEMO_BOOKED", label: `Demos Booked (${counts.demoCount})` },
              ...(counts.closedOutCount > 0
                ? [{ key: "CLOSED_OUT" as const, label: `Bounced / Declined (${counts.closedOutCount})` }]
                : []),
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStageFilter(tab.key)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                stageFilter === tab.key
                  ? "bg-violet-500 text-white shadow-sm"
                  : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Hand-pick Selection Bar (Owner) */}
      {canManageSettings && filteredLeads.length > 0 && (
        <div className="rounded-xl border border-violet-500/30 bg-violet-950/20 p-3 flex flex-wrap items-center gap-2.5 text-xs">
          <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-200 font-semibold">
            <input
              type="checkbox"
              className="h-4 w-4 accent-violet-500 cursor-pointer"
              checked={filteredLeads.length > 0 && filteredLeads.every((l) => selectedIds.has(l.companyId))}
              onChange={(e) =>
                setSelectedIds(e.target.checked ? new Set(filteredLeads.map((l) => l.companyId)) : new Set())
              }
            />
            <span>Select all {filteredLeads.length} shown</span>
          </label>
          <span className="text-zinc-400">
            <strong className="text-white">{selectedIds.size}</strong> selected
          </span>
          {selectedIds.size > 0 && (
            <>
              <select
                value={selectAssignTo}
                onChange={(e) => setSelectAssignTo(e.target.value)}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-white focus:outline-none"
              >
                <option value="">Choose who gets these leads...</option>
                <option value="__UNASSIGN__">Unassigned (take back)</option>
                {teamMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({ROLE_PRESETS[m.role]?.shortLabel || m.role})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!selectAssignTo || selectPending}
                onClick={async () => {
                  setSelectPending(true);
                  const ok = await onAssignSelected(
                    Array.from(selectedIds),
                    selectAssignTo === "__UNASSIGN__" ? "" : selectAssignTo
                  );
                  setSelectPending(false);
                  if (ok) {
                    setSelectedIds(new Set());
                    setSelectAssignTo("");
                  }
                }}
                className="px-3 py-1.5 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-40 text-white font-bold transition cursor-pointer"
              >
                {selectPending ? "Assigning..." : `Assign ${selectedIds.size} Selected`}
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 text-zinc-300 hover:text-white cursor-pointer"
              >
                Clear
              </button>
            </>
          )}
        </div>
      )}

      {/* Empty State */}
      {filteredLeads.length === 0 ? (
        <div className="p-10 text-center rounded-2xl border border-zinc-800/80 bg-[#121215] space-y-3">
          <Mail className="w-7 h-7 text-violet-400 mx-auto" />
          <p className="text-sm font-bold text-white">
            {counts.total === 0
              ? "No Product Marketing leads assigned yet"
              : "No leads match the selected email filter"}
          </p>
          {counts.total > 0 && (
            <button
              type="button"
              onClick={() => {
                setStageFilter("ALL");
                setDateFilter("ALL");
                setSearch("");
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-violet-500 hover:bg-violet-400 text-white px-4 py-1.5 text-xs font-bold transition cursor-pointer"
            >
              Reset Filters &amp; Show All ({counts.total})
            </button>
          )}
        </div>
      ) : viewMode === "TABLE" ? (
        /* =====================================================================
           EMAIL-FIRST TABLE VIEW (Zero Phone Column, 1-Click Copy Email & Stage)
           ===================================================================== */
        <div className="rounded-2xl border border-zinc-800/90 bg-[#0d0d11] overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-zinc-800 bg-[#13131a] text-[11px] uppercase tracking-wider text-zinc-400">
                  <th className="py-3 px-3 font-semibold">{canManageSettings ? "Pick" : "#"}</th>
                  <th className="py-3 px-3 font-semibold">Company &amp; Website</th>
                  <th className="py-3 px-3 font-semibold">Decision Maker</th>
                  <th className="py-3 px-3 font-semibold">Business Email (1-Click Copy)</th>
                  <th className="py-3 px-3 font-semibold">Email Stage</th>
                  <th className="py-3 px-3 font-semibold">Follow-Up</th>
                  {smartFields.slice(0, 3).map((sf) => (
                    <th key={sf.key} className="py-3 px-3 font-semibold">
                      {sf.shortLabel || sf.label}
                    </th>
                  ))}
                  {canManageSettings && (
                    <th className="py-3 px-3 font-semibold">Assigned To</th>
                  )}
                  <th className="py-3 px-3 font-semibold">Latest Outreach Note</th>
                  <th className="py-3 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {displayedLeads.map((lead, idx) => {
                  const email = lead.bestContact?.email || "";
                  const dmName = lead.bestContact?.name || "";
                  const dmTitle = lead.bestContact?.title || "";
                  const emailStage = deriveEmailStage(lead);
                  const followUpInfo = formatFollowUpLabel(lead.nextFollowUp);
                  const cleanNotes = emailizeNotes(stripFollowUpTagFromNotes(lead.notes));
                  const firstNoteLine = cleanNotes.split("\n").find((l) => l.trim().length > 0) || "";

                  return (
                    <tr
                      key={lead.companyId}
                      className="hover:bg-white/[0.02] transition-colors align-middle"
                    >
                      <td className="py-3 px-3 font-mono text-zinc-500">
                        {canManageSettings ? (
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-violet-500 cursor-pointer"
                            checked={selectedIds.has(lead.companyId)}
                            onChange={() => toggleSelected(lead.companyId)}
                          />
                        ) : (
                          idx + 1
                        )}
                      </td>

                      <td className="py-3 px-3 max-w-[220px]">
                        <div className="font-bold text-white truncate" title={lead.name}>
                          {lead.name}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-zinc-400 mt-0.5">
                          {lead.website ? (
                            <a
                              href={lead.website}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-violet-300 hover:underline inline-flex items-center gap-1 truncate max-w-[170px]"
                            >
                              <Globe className="w-3 h-3 shrink-0" />
                              <span className="truncate">
                                {lead.website.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
                              </span>
                            </a>
                          ) : (
                            <span className="text-zinc-600">No website</span>
                          )}
                        </div>
                        {(lead.city || lead.state) && (
                          <div className="text-[10px] text-zinc-500 mt-0.5">
                            {[lead.city, lead.state].filter(Boolean).join(", ")}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 max-w-[170px]">
                        <div className="font-medium text-zinc-200 truncate">
                          {dmName || "Founder / Team"}
                        </div>
                        {dmTitle && (
                          <div className="text-[11px] text-zinc-500 truncate">{dmTitle}</div>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        {email ? (
                          <button
                            type="button"
                            onClick={() => copyText(email, `tbl_em_${lead.companyId}`)}
                            className="group inline-flex items-center gap-2 rounded-lg border border-violet-500/30 bg-violet-500/10 hover:bg-violet-500/20 px-2.5 py-1.5 text-xs font-mono text-violet-200 transition cursor-pointer max-w-[240px]"
                            title="Click to copy email address"
                          >
                            <Mail className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                            <span className="truncate">{email}</span>
                            {copiedKey === `tbl_em_${lead.companyId}` ? (
                              <span className="text-[10px] font-sans font-bold text-emerald-300 shrink-0 flex items-center gap-0.5">
                                <Check className="w-3 h-3" />
                                Copied
                              </span>
                            ) : (
                              <Copy className="w-3 h-3 text-violet-300/70 group-hover:text-white shrink-0" />
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => canEditContacts && onOpenEditLead(lead)}
                            className="text-[11px] text-zinc-400 hover:text-white underline cursor-pointer"
                          >
                            + Add Email
                          </button>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        <select
                          value={emailStage.key}
                          onChange={(e) =>
                            handleInlineStageSelect(lead, e.target.value as EmailStageKey)
                          }
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold bg-[#09090b] cursor-pointer focus:outline-none ${emailStage.def.badge}`}
                        >
                          <option value="NEW" className="bg-zinc-900 text-zinc-200">
                            Not Emailed Yet
                          </option>
                          {EMAIL_OUTCOME_ORDER.map((k) => (
                            <option key={k} value={k} className="bg-zinc-900 text-zinc-100">
                              {EMAIL_STAGE_DEFS[k].label}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        {lead.nextFollowUp ? (
                          <button
                            type="button"
                            onClick={() => canEditContacts && onOpenFollowUp(lead)}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold cursor-pointer ${
                              followUpInfo.isOverdue
                                ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                                : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                            }`}
                          >
                            <Clock className="w-3 h-3" />
                            <span>{followUpInfo.text}</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => canEditContacts && onOpenFollowUp(lead)}
                            className="text-[11px] text-zinc-500 hover:text-zinc-200 cursor-pointer"
                          >
                            + Set Date
                          </button>
                        )}
                      </td>

                      {smartFields.slice(0, 3).map((sf) => {
                        const val = resolveSmartFieldValue(lead, sf);
                        return (
                          <td key={sf.key} className="py-3 px-3">
                            <select
                              value={val}
                              onChange={(e) => onSmartFieldChange(lead, sf, e.target.value)}
                              className="rounded-md border border-zinc-800 bg-[#09090b] px-2 py-1 text-[11px] text-zinc-200 focus:border-violet-500 focus:outline-none cursor-pointer max-w-[140px]"
                            >
                              {!sf.options.includes(val) && <option value={val}>{val}</option>}
                              {sf.options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          </td>
                        );
                      })}

                      {canManageSettings && (
                        <td className="py-3 px-3">
                          <select
                            value={lead.assignedMemberId || ""}
                            disabled={assignPendingId === lead.companyId}
                            onChange={(e) => onAssignLead(lead.companyId, e.target.value)}
                            className="rounded-md border border-zinc-800 bg-[#09090b] px-2 py-1 text-[11px] text-zinc-200 cursor-pointer"
                          >
                            <option value="">Unassigned</option>
                            {teamMembers.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        </td>
                      )}

                      <td className="py-3 px-3 max-w-[220px]">
                        {firstNoteLine ? (
                          <span className="text-[11px] text-zinc-300 line-clamp-2" title={cleanNotes}>
                            {firstNoteLine}
                          </span>
                        ) : (
                          <span className="text-[11px] text-zinc-600 italic">No outreach logged</span>
                        )}
                      </td>

                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openOutcomeModal(lead)}
                            className="px-2.5 py-1 rounded-lg bg-violet-500 hover:bg-violet-400 text-white font-bold text-[11px] transition cursor-pointer"
                          >
                            Log Email
                          </button>
                          {canEditContacts && (
                            <button
                              type="button"
                              onClick={() => onOpenEditLead(lead)}
                              className="p-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white transition cursor-pointer"
                              title="Edit lead details"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* =====================================================================
           EMAIL OUTREACH CARDS VIEW (Zero Phone Numbers, Copy Email + Log Email)
           ===================================================================== */
        <div className="space-y-4">
          {displayedLeads.map((lead) => {
            const email = lead.bestContact?.email || "";
            const dmName = lead.bestContact?.name || "";
            const dmTitle = lead.bestContact?.title || "";
            const emailStage = deriveEmailStage(lead);
            const followUpInfo = formatFollowUpLabel(lead.nextFollowUp);
            const dateInfo = classifyLeadDate(lead);
            const cleanNotes = emailizeNotes(stripFollowUpTagFromNotes(lead.notes));
            const noteLines = cleanNotes
              ? cleanNotes.split("\n").filter((l) => l.trim().length > 0)
              : [];
            const isNotesOpen = Boolean(expandedNotesIds[lead.companyId]);
            const draft = buildOutreachDraft({
              companyName: lead.name,
              contactName: dmName,
              city: lead.city,
              senderName: activeMember?.name || activeActorName,
            });

            return (
              <div
                key={lead.companyId}
                className="rounded-xl border border-zinc-800/90 bg-[#121215] p-5 space-y-4 transition hover:border-violet-500/35"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800/80 pb-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      {canManageSettings && (
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-violet-500 cursor-pointer"
                          checked={selectedIds.has(lead.companyId)}
                          onChange={() => toggleSelected(lead.companyId)}
                          title="Select this lead"
                        />
                      )}
                      <h2 className="text-base font-bold text-white tracking-tight">
                        {lead.name}
                      </h2>

                      <span
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-[11px] font-semibold ${emailStage.def.badge}`}
                        title={emailStage.def.meaning}
                      >
                        <span className={`h-2 w-2 rounded-full ${emailStage.def.dot}`} />
                        <span>{emailStage.def.label}</span>
                        {emailStage.attempts > 0 && (
                          <span className="rounded bg-black/30 px-1 text-[9px] font-bold text-zinc-200">
                            {emailStage.attempts}x
                          </span>
                        )}
                      </span>

                      <span className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-0.5 text-[11px] text-zinc-400">
                        <Clock className="w-3 h-3" />
                        <span>{dateInfo.shortBadge}</span>
                      </span>

                      {lead.nextFollowUp ? (
                        <button
                          type="button"
                          onClick={() => canEditContacts && onOpenFollowUp(lead)}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-xs font-semibold transition cursor-pointer ${
                            followUpInfo.isOverdue
                              ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                              : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                          }`}
                        >
                          <Calendar className="w-3 h-3" />
                          <span>
                            {followUpInfo.isOverdue ? "Overdue: " : "Follow-Up: "}
                            {followUpInfo.text}
                          </span>
                        </button>
                      ) : (
                        canEditContacts && (
                          <button
                            type="button"
                            onClick={() => onOpenFollowUp(lead)}
                            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-zinc-700 bg-[#09090b] hover:border-zinc-500 px-2.5 py-0.5 text-xs text-zinc-400 hover:text-white transition cursor-pointer"
                          >
                            <Calendar className="w-3 h-3 text-amber-400" />
                            <span>+ Schedule Follow-Up</span>
                          </button>
                        )
                      )}
                    </div>

                    {/* Location & Website Row (No phone numbers) */}
                    <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
                      {(lead.city || lead.state) && (
                        <span className="flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-zinc-500" />
                          <span>{[lead.city, lead.state].filter(Boolean).join(", ")}</span>
                        </span>
                      )}

                      {lead.website && (
                        <div className="inline-flex items-center gap-1.5">
                          <a
                            href={lead.website}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-violet-300 hover:text-white hover:underline flex items-center gap-1 font-medium"
                          >
                            <Globe className="w-3.5 h-3.5 text-violet-400" />
                            <span>
                              {lead.website.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "")}
                            </span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => copyText(lead.website!, `web_${lead.companyId}`)}
                            className="text-[10px] text-zinc-500 hover:text-zinc-200 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 cursor-pointer"
                            title="Copy website URL"
                          >
                            {copiedKey === `web_${lead.companyId}` ? "Copied" : "Copy URL"}
                          </button>
                        </div>
                      )}

                      {canManageSettings && (
                        <div className="inline-flex items-center gap-1.5">
                          <Users className="w-3 h-3 text-zinc-500" />
                          <span className="text-[11px] text-zinc-500">Assigned:</span>
                          <select
                            value={lead.assignedMemberId || ""}
                            disabled={assignPendingId === lead.companyId}
                            onChange={(e) => onAssignLead(lead.companyId, e.target.value)}
                            className="rounded border border-zinc-800 bg-[#09090b] px-2 py-0.5 text-[11px] text-zinc-200 cursor-pointer"
                          >
                            <option value="">Unassigned</option>
                            {teamMembers.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name} ({ROLE_PRESETS[m.role]?.shortLabel || m.role})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Top-Right Action Buttons (No "Send Email" button — Copy-First workflow) */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenBookDemo(lead)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-950/40 hover:bg-emerald-900/60 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:text-white transition cursor-pointer"
                    >
                      <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{emailStage.key === "DEMO_BOOKED" ? "Track / Book Demo" : "Book Demo"}</span>
                    </button>

                    {canEditContacts && (
                      <button
                        type="button"
                        onClick={() => onOpenEditLead(lead)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-[#09090b] hover:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:text-white transition cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5 text-zinc-400" />
                        <span>Edit Lead</span>
                      </button>
                    )}

                    <div className="text-right pl-2 border-l border-zinc-800">
                      <div className="text-[10px] uppercase tracking-wider text-zinc-500">
                        ICP Fit
                      </div>
                      <div className="text-sm font-bold text-violet-300">
                        {lead.icpScore}/100
                      </div>
                    </div>
                  </div>
                </div>

                {/* Primary Email Outreach Bar (Decision Maker + 1-Click Copy Email + Log Email Outcome) */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 rounded-xl border border-violet-500/20 bg-[#09090b] p-4 items-center">
                  <button
                    type="button"
                    onClick={() => canEditContacts && onOpenEditLead(lead)}
                    className="text-left group cursor-pointer"
                    title="Click to edit Decision Maker name, title, or email"
                  >
                    <div className="text-[11px] text-zinc-500 flex items-center gap-1">
                      <User className="w-3 h-3 text-violet-400" />
                      <span>Decision Maker / Contact</span>
                      {canEditContacts && (
                        <Pencil className="w-2.5 h-2.5 opacity-0 group-hover:opacity-100 text-zinc-400 transition" />
                      )}
                    </div>
                    <div className="font-semibold text-sm text-white mt-0.5 group-hover:underline">
                      {dmName || "Founder / Marketing Lead"}
                    </div>
                    <div className="text-xs text-zinc-400">
                      {dmTitle || "Verified Company Contact"}
                    </div>
                  </button>

                  {/* Center: 1-Click Copy Email (Equivalent to Copy Number for Cold Callers) */}
                  <div className="flex flex-col items-start md:items-center">
                    <div className="text-[11px] text-zinc-500 mb-1">
                      Direct Business Email (Click to Copy)
                    </div>
                    {email ? (
                      <button
                        type="button"
                        onClick={() => copyText(email, `card_em_${lead.companyId}`)}
                        className="group inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-violet-500/10 hover:bg-violet-500/20 border border-violet-500/35 hover:border-violet-400 transition cursor-pointer max-w-full"
                        title="Click to copy email address to clipboard"
                      >
                        <Mail className="w-4 h-4 text-violet-300 shrink-0" />
                        <span className="font-mono font-bold text-sm text-violet-200 group-hover:text-white truncate max-w-[240px]">
                          {email}
                        </span>
                        {copiedKey === `card_em_${lead.companyId}` ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-sans font-bold text-emerald-300 bg-emerald-500/15 px-2 py-0.5 rounded border border-emerald-500/30 shrink-0">
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span>Copied!</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-300 bg-violet-500/15 px-2 py-0.5 rounded border border-violet-500/25 shrink-0">
                            <Copy className="w-3 h-3" />
                            <span>Copy Email</span>
                          </span>
                        )}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => canEditContacts && onOpenEditLead(lead)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-dashed border-zinc-700 text-xs text-zinc-300 hover:text-white hover:border-violet-400 transition cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5 text-violet-400" />
                        <span>Add Business Email</span>
                      </button>
                    )}
                  </div>

                  {/* Right: 1-Click Quick Mark Emailed + Full Log Email Outcome Modal */}
                  <div className="flex flex-wrap items-center justify-start md:justify-end gap-2">
                    {emailStage.key !== "NEW" && (
                      <button
                        type="button"
                        onClick={() => onResetLead(lead)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 px-2.5 py-2 text-xs font-semibold text-rose-200 transition cursor-pointer"
                        title="Reset email status back to Ready to Email"
                      >
                        <span>↺ Reset</span>
                      </button>
                    )}

                    {emailStage.key === "NEW" && (
                      <button
                        type="button"
                        onClick={() => handleInlineStageSelect(lead, "EMAILED")}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 px-3 py-2 text-xs font-bold text-violet-200 transition cursor-pointer"
                        title="Mark as Emailed & auto-set +2 day follow-up"
                      >
                        <Check className="w-3.5 h-3.5 text-violet-300" />
                        <span>Mark Emailed</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => openOutcomeModal(lead)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-white hover:bg-zinc-200 px-4 py-2 text-xs font-bold text-black transition cursor-pointer shadow-sm"
                    >
                      <MailCheck className="w-3.5 h-3.5" />
                      <span>Log Email Outcome</span>
                    </button>
                  </div>
                </div>

                {/* Product Qualification / Custom Smart Columns */}
                {smartFields.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    {smartFields.map((sf) => {
                      const val = resolveSmartFieldValue(lead, sf);
                      return (
                        <div
                          key={sf.key}
                          className="rounded-lg border border-zinc-800/90 bg-[#09090b] px-3 py-2 space-y-1"
                        >
                          <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold truncate">
                            {sf.label}
                          </div>
                          <select
                            value={val}
                            onChange={(e) => onSmartFieldChange(lead, sf, e.target.value)}
                            className="w-full bg-transparent text-xs font-semibold text-zinc-200 focus:outline-none cursor-pointer"
                          >
                            {!sf.options.includes(val) && <option value={val} className="bg-zinc-900">{val}</option>}
                            {sf.options.map((opt) => (
                              <option key={opt} value={opt} className="bg-zinc-900">
                                {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Quick Copy Outreach Subject & Intro + Expandable Website Intelligence */}
                <div className="rounded-xl border border-violet-500/20 bg-violet-950/10 p-3.5 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                      <span className="font-bold text-violet-200">
                        Quick Outreach Copy &amp; Lead Intelligence
                      </span>
                      <span className="text-[11px] text-zinc-400 truncate max-w-xs">
                        Subject: &ldquo;{draft.subject}&rdquo;
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => copyText(draft.subject, `subj_${lead.companyId}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/30 text-[11px] font-semibold text-violet-200 transition cursor-pointer"
                      >
                        {copiedKey === `subj_${lead.companyId}` ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span className="text-emerald-300">Subject Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy Subject</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => copyText(draft.body, `body_${lead.companyId}`)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/30 text-[11px] font-semibold text-violet-200 transition cursor-pointer"
                      >
                        {copiedKey === `body_${lead.companyId}` ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span className="text-emerald-300">Intro Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>Copy Intro Opener</span>
                          </>
                        )}
                      </button>

                      {lead.researchSummary && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedIntelId((prev) =>
                              prev === lead.companyId ? null : lead.companyId
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-zinc-300 hover:text-white cursor-pointer"
                        >
                          {expandedIntelId === lead.companyId ? (
                            <>
                              <ChevronUp className="w-3 h-3" />
                              <span>Hide Research</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3 h-3" />
                              <span>Website Research</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {expandedIntelId === lead.companyId && lead.researchSummary && (
                    <div className="mt-2 p-3 rounded-lg bg-[#09090b] border border-zinc-800 text-zinc-300 text-xs leading-relaxed whitespace-pre-wrap max-h-56 overflow-y-auto">
                      {lead.researchSummary}
                    </div>
                  )}
                </div>

                {/* Email Outreach Log History & Notes */}
                <div className="rounded-xl border border-zinc-800/80 bg-[#09090b]/80 p-3.5 text-xs space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="w-3.5 h-3.5 text-violet-400" />
                      <span className="font-bold text-zinc-100">
                        Email Outreach History &amp; Notes
                      </span>
                      {noteLines.length > 0 && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 font-semibold">
                          {noteLines.length} {noteLines.length === 1 ? "entry" : "entries"}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {noteLines.length > 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedNotesIds((prev) => ({
                              ...prev,
                              [lead.companyId]: !prev[lead.companyId],
                            }))
                          }
                          className="text-[11px] font-semibold text-violet-300 hover:text-white px-2 py-0.5 rounded bg-violet-500/10 border border-violet-500/20 cursor-pointer"
                        >
                          {isNotesOpen ? "Collapse" : `View All (${noteLines.length})`}
                        </button>
                      )}
                      {cleanNotes && (
                        <button
                          type="button"
                          onClick={() => copyText(cleanNotes, `notes_${lead.companyId}`)}
                          className="text-[11px] text-zinc-400 hover:text-white px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                          <span>
                            {copiedKey === `notes_${lead.companyId}` ? "Copied" : "Copy Notes"}
                          </span>
                        </button>
                      )}
                      {canEditContacts && (
                        <button
                          type="button"
                          onClick={() => onOpenEditLead(lead)}
                          className="text-[11px] text-zinc-300 hover:text-white px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>{cleanNotes ? "Edit Notes" : "+ Add Note"}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {cleanNotes ? (
                    <div
                      className={`p-3 rounded-lg bg-zinc-950/80 border border-zinc-800/80 text-zinc-200 whitespace-pre-wrap leading-relaxed ${
                        isNotesOpen ? "max-h-64 overflow-y-auto" : "line-clamp-2"
                      }`}
                    >
                      {cleanNotes}
                    </div>
                  ) : (
                    <div className="text-zinc-500 italic">
                      No email outreach logged yet. Copy the email above, send your message, then click &ldquo;Log Email Outcome&rdquo;.
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Load More Pagination */}
      {filteredLeads.length > visibleCount && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-zinc-800 bg-[#121215] text-xs">
          <span className="text-zinc-400">
            Showing <strong className="text-white">{displayedLeads.length}</strong> of{" "}
            <strong className="text-white">{filteredLeads.length}</strong> leads
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setVisibleCount((p) => p + 50)}
              className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-white font-semibold cursor-pointer"
            >
              Load Next 50
            </button>
            <button
              type="button"
              onClick={() => setVisibleCount(filteredLeads.length)}
              className="px-3 py-2 rounded-lg border border-zinc-800 text-zinc-400 hover:text-white cursor-pointer"
            >
              Show All ({filteredLeads.length})
            </button>
          </div>
        </div>
      )}

      {/* =====================================================================
          LOG EMAIL OUTCOME MODAL (Responsive • 100% Email Marketing Vocabulary)
         ===================================================================== */}
      {outcomeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-lg max-h-[92vh] flex flex-col rounded-2xl border border-zinc-700/80 bg-[#121215] shadow-2xl overflow-hidden">
            <div className="shrink-0 px-4 sm:px-5 py-3.5 sm:py-4 border-b border-zinc-800 flex items-center justify-between gap-3 bg-zinc-900/50">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-300 shrink-0">
                  <MailCheck className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs sm:text-sm font-bold text-white truncate">
                    Log Email Outcome &mdash; {outcomeTarget.name}
                  </h3>
                  <p className="text-[11px] text-zinc-400 truncate">
                    Record your outreach status, reply notes, and next email follow-up date.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOutcomeTarget(null)}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              id="pm-email-outcome-form"
              onSubmit={submitOutcomeModal}
              className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 text-xs"
            >
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-zinc-400 mb-2">
                  Select Email Outreach Outcome
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {EMAIL_OUTCOME_ORDER.map((stageKey) => {
                    const def = EMAIL_STAGE_DEFS[stageKey];
                    const selected = chosenStage === stageKey;
                    return (
                      <button
                        key={stageKey}
                        type="button"
                        onClick={() => {
                          setChosenStage(stageKey);
                          if (EMAIL_TERMINAL_STAGES.has(stageKey)) {
                            setOutcomeFollowUpInput("");
                          } else if (!outcomeFollowUpInput) {
                            setOutcomeFollowUpInput(buildPresetFollowUpIso("TWO_DAYS"));
                          }
                        }}
                        className={`flex flex-col items-start gap-0.5 rounded-xl border p-2.5 text-left transition cursor-pointer ${
                          selected
                            ? `${def.selected} text-white font-bold`
                            : "border-zinc-800 bg-[#09090b] text-zinc-300 hover:border-zinc-600"
                        }`}
                      >
                        <span className="flex items-center gap-1.5">
                          <span className={`h-2 w-2 rounded-full ${def.dot}`} />
                          <span>{def.label}</span>
                        </span>
                        <span className="text-[10px] font-normal text-zinc-500 line-clamp-1">
                          {def.meaning}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                    Verified Recipient Email
                  </label>
                  <input
                    type="email"
                    value={outcomeEmailInput}
                    onChange={(e) => setOutcomeEmailInput(e.target.value)}
                    placeholder="founder@company.com"
                    className="w-full rounded-lg border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
                  />
                </div>

                {!EMAIL_TERMINAL_STAGES.has(chosenStage) && (
                  <div>
                    <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                      Next Email Follow-Up
                    </label>
                    <input
                      type="text"
                      value={outcomeFollowUpInput}
                      onChange={(e) => setOutcomeFollowUpInput(e.target.value)}
                      placeholder="e.g. Tomorrow 10:00 AM or YYYY-MM-DD"
                      className="w-full rounded-lg border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
                    />
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {(
                        [
                          { label: "Tomorrow", preset: "TOMORROW" },
                          { label: "+2 Days", preset: "TWO_DAYS" },
                          { label: "Next Week", preset: "NEXT_WEEK" },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.preset}
                          type="button"
                          onClick={() =>
                            setOutcomeFollowUpInput(buildPresetFollowUpIso(p.preset))
                          }
                          className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[10px] text-zinc-300 hover:text-white cursor-pointer"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Outreach Note / Campaign / Reply Summary
                </label>
                <textarea
                  rows={3}
                  value={outcomeNotesInput}
                  onChange={(e) => setOutcomeNotesInput(e.target.value)}
                  placeholder="e.g. Sent Intro Email #1 from Gmail / Prospect replied asking for Loom video..."
                  className="w-full rounded-lg border border-zinc-800 bg-[#09090b] px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-violet-500 focus:outline-none"
                />
              </div>
            </form>

            <div className="shrink-0 flex flex-wrap items-center justify-end gap-2 px-4 sm:px-5 py-3 border-t border-zinc-800 bg-zinc-950/90 text-xs">
              <button
                type="button"
                onClick={() => setOutcomeTarget(null)}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="pm-email-outcome-form"
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 text-white font-bold shadow-sm transition cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Save Email Outcome</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
