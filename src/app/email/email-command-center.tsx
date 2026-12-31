"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Mail,
  Flame,
  RefreshCw,
  Plus,
  Play,
  Pause,
  Send,
  ShieldBan,
  CheckCircle2,
  ExternalLink,
  AlertTriangle,
  Inbox,
  Users,
  Activity,
  Sparkles,
  Loader2,
  Building2,
} from "lucide-react";
import {
  enrollMarketLeadsAction,
  handleHotReplyDispositionAction,
  linkOrCreateCampaignAction,
  sendHumanReplyAction,
  syncInstantlyNowAction,
  toggleCampaignStatusAction,
} from "./actions";

interface EmailCampaignRow {
  id: string;
  marketId: string;
  name: string;
  instantlyCampaignId: string;
  offerAngle: string | null;
  leadMagnet: string | null;
  status: string;
  dailyLimit: number;
  sentCount: number;
  openCount: number;
  replyCount: number;
  positiveReplyCount: number;
  bounceCount: number;
  lastSyncedAt: string | null;
}

interface EnrollmentRow {
  id: string;
  companyId: string;
  campaignId: string;
  instantlyCampaignId: string;
  recipientEmail: string;
  recipientName: string | null;
  offerAngle: string | null;
  status: string;
  enrolledAt: string;
  lastEventAt: string | null;
  pausedAt: string | null;
  pauseReason: string | null;
  openCount: number;
  clickCount: number;
  replySentiment: string;
  replyPreview: string | null;
  replySubject: string | null;
  needsOwnerReply: boolean;
  humanRepliedAt: string | null;
  isHotBoosted: boolean;
  companyName: string;
  companyWebsite: string | null;
  companyPhone: string | null;
  companyCity: string | null;
  companyState: string | null;
  companyStatus: string;
}

interface InstantlyAccountItem {
  email: string;
  status?: number | string | null;
  warmup_status?: number | string | null;
  warmup_score?: number | null;
  stat_warmup_score?: number | null;
  daily_limit?: number | null;
}

interface RemoteCampaignItem {
  id: string;
  name: string;
  status?: number | string | null;
  daily_limit?: number | null;
}

export interface EmailCommandCenterProps {
  initialData: {
    configured: boolean;
    remoteError: string | null;
    market: { id: string; key: string; name: string } | null;
    accounts: InstantlyAccountItem[];
    remoteCampaigns: RemoteCampaignItem[];
    campaigns: EmailCampaignRow[];
    enrollments: EnrollmentRow[];
    hotReplies: EnrollmentRow[];
    enrollableCount: number;
  };
}

const STATUS_BADGE: Record<string, string> = {
  QUEUED: "bg-zinc-800 text-zinc-300 border-zinc-700",
  ACTIVE: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  PAUSED: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  PAUSED_REPLIED: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  BOOKED: "bg-emerald-500/20 text-emerald-200 border-emerald-400/40",
  BOUNCED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  UNSUBSCRIBED: "bg-rose-500/20 text-rose-200 border-rose-500/40",
  COMPLETED: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
};

const SENTIMENT_BADGE: Record<string, string> = {
  POSITIVE: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  QUESTION: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  NOT_NOW: "bg-zinc-800 text-zinc-300 border-zinc-700",
  UNSUBSCRIBE: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  BOUNCE: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  NONE: "bg-zinc-900 text-zinc-400 border-zinc-800",
};

export function EmailCommandCenter({ initialData }: EmailCommandCenterProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<"hot" | "campaigns" | "sequences">(
    initialData.hotReplies.length > 0 ? "hot" : "campaigns"
  );
  const [syncing, setSyncing] = useState(false);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Campaign create/link state
  const [campName, setCampName] = useState(
    initialData.market ? `${initialData.market.name} — Outbound` : "Niche Outbound"
  );
  const [remoteCampId, setRemoteCampId] = useState("");
  const [offerAngle, setOfferAngle] = useState("");
  const [leadMagnet, setLeadMagnet] = useState("");
  const [dailyLimit, setDailyLimit] = useState(30);
  const [creatingCamp, setCreatingCamp] = useState(false);
  const [enrollingId, setEnrollingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Hot replies human reply drafts
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [seqFilter, setSeqFilter] = useState<string>("ALL");

  const {
    configured,
    remoteError,
    market,
    accounts,
    remoteCampaigns,
    campaigns,
    enrollments,
    hotReplies,
    enrollableCount,
  } = initialData;

  const handleSync = async () => {
    setSyncing(true);
    setBanner(null);
    try {
      const res = await syncInstantlyNowAction();
      if (res.ok) {
        setBanner({
          type: "ok",
          text: `Synced ${res.syncedCampaigns} campaign(s), processed ${res.repliesProcessed} new replies, auto-paused ${res.sequencesPaused} sequence(s), added ${res.dncAdded} DNC.`,
        });
        router.refresh();
      } else {
        setBanner({ type: "err", text: res.error || "Sync failed" });
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateOrLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingCamp(true);
    setBanner(null);
    try {
      const res = await linkOrCreateCampaignAction({
        name: campName,
        instantlyCampaignId: remoteCampId || undefined,
        offerAngle: offerAngle || undefined,
        leadMagnet: leadMagnet || undefined,
        dailyLimit,
      });
      if (res.ok) {
        setBanner({ type: "ok", text: `Campaign "${res.campaign?.name}" linked to ${market?.name || "active niche"}.` });
        setRemoteCampId("");
        setOfferAngle("");
        setLeadMagnet("");
        router.refresh();
      } else {
        setBanner({ type: "err", text: res.error || "Failed to save campaign" });
      }
    } finally {
      setCreatingCamp(false);
    }
  };

  const handleEnroll = async (campaignId: string) => {
    setEnrollingId(campaignId);
    setBanner(null);
    try {
      const res = await enrollMarketLeadsAction({ campaignId, limit: 50 });
      if (res.ok) {
        setBanner({
          type: "ok",
          text: `Enrolled ${res.enrolledCount} verified leads into sequence (${res.skippedCount} skipped/duplicate/DNC).`,
        });
        router.refresh();
      } else {
        setBanner({ type: "err", text: res.error || "Enrollment failed" });
      }
    } finally {
      setEnrollingId(null);
    }
  };

  const handleToggleCampaign = async (campaignId: string, currentStatus: string) => {
    setTogglingId(campaignId);
    setBanner(null);
    try {
      const targetState = currentStatus === "ACTIVE" ? "PAUSED" : "ACTIVE";
      const res = await toggleCampaignStatusAction({ campaignId, targetState });
      if (res.ok) {
        setBanner({ type: "ok", text: `Campaign updated to ${targetState}.` });
        router.refresh();
      } else {
        setBanner({ type: "err", text: res.error || "Failed to toggle campaign" });
      }
    } finally {
      setTogglingId(null);
    }
  };

  const handleSendHumanReply = async (enrollmentId: string) => {
    const body = (replyDrafts[enrollmentId] || "").trim();
    if (!body) {
      setBanner({ type: "err", text: "Write your human reply before sending." });
      return;
    }
    setReplyingId(enrollmentId);
    setBanner(null);
    try {
      const res = await sendHumanReplyAction({ enrollmentId, replyText: body });
      if (res.ok) {
        setReplyDrafts((prev) => ({ ...prev, [enrollmentId]: "" }));
        setBanner({ type: "ok", text: "Human reply sent via Instantly thread!" });
        router.refresh();
      } else {
        setBanner({ type: "err", text: res.error || "Failed to send reply" });
      }
    } finally {
      setReplyingId(null);
    }
  };

  const handleDisposition = async (enrollmentId: string, mode: "resolve" | "dnc") => {
    setReplyingId(enrollmentId);
    setBanner(null);
    try {
      const res = await handleHotReplyDispositionAction({ enrollmentId, mode });
      if (res.ok) {
        setBanner({
          type: "ok",
          text:
            mode === "dnc"
              ? "Prospect & domain added to Global DNC + Instantly blocklist; sequence stopped."
              : "Marked thread as resolved.",
        });
        router.refresh();
      } else {
        setBanner({ type: "err", text: res.error || "Action failed" });
      }
    } finally {
      setReplyingId(null);
    }
  };

  const filteredSequences =
    seqFilter === "ALL" ? enrollments : enrollments.filter((e) => e.status === seqFilter);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-zinc-800 pb-5">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Mail className="w-5 h-5" />
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-white">
              Email Automation &amp; Hot Replies
            </h1>
            {market && (
              <span className="px-2.5 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-emerald-400" />
                {market.name}
              </span>
            )}
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                configured
                  ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                  : "bg-rose-500/10 text-rose-300 border-rose-500/30"
              }`}
            >
              {configured ? "Instantly API v2 Connected" : "API Key Missing"}
            </span>
          </div>
          <p className="text-xs text-zinc-400 mt-1.5">
            Niche-isolated cold email sequences via Instantly Growth. Sequences auto-pause immediately on reply, booking, or DNC; warm leads route here for human reply only.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSync}
          disabled={syncing || !configured}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-bold text-white transition disabled:opacity-50 cursor-pointer shrink-0"
        >
          {syncing ? <Loader2 className="w-4 h-4 animate-spin text-emerald-400" /> : <RefreshCw className="w-4 h-4 text-emerald-400" />}
          <span>{syncing ? "Syncing Instantly..." : "Sync Replies & Stats Now"}</span>
        </button>
      </div>

      {/* Warmup / Config Notice */}
      {accounts.length === 0 && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 flex items-start gap-3 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold text-amber-100">0 Sending Mailboxes Connected in Instantly:</span>{" "}
            Connect 2–3 secondary domains &amp; mailboxes inside your Instantly dashboard and turn <strong>Warmup ON</strong> for 14 days before activating outbound sends. Campaign linking and lead staging work right now.
          </div>
        </div>
      )}

      {remoteError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {remoteError}
        </div>
      )}

      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-medium ${
            banner.type === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
              : "border-rose-500/30 bg-rose-500/10 text-rose-200"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4">
          <div className="text-[11px] uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Flame className="w-3.5 h-3.5 text-amber-400" /> Hot Replies (Human Action)
          </div>
          <div className="text-2xl font-extrabold text-white mt-1">{hotReplies.length}</div>
        </div>
        <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4">
          <div className="text-[11px] uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-emerald-400" /> Active Niche Campaigns
          </div>
          <div className="text-2xl font-extrabold text-white mt-1">
            {campaigns.filter((c) => c.status === "ACTIVE").length} / {campaigns.length}
          </div>
        </div>
        <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4">
          <div className="text-[11px] uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-cyan-400" /> Verified Leads Ready
          </div>
          <div className="text-2xl font-extrabold text-white mt-1">{enrollableCount}</div>
        </div>
        <div className="rounded-2xl border border-zinc-800 bg-zinc-950/70 p-4">
          <div className="text-[11px] uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
            <Mail className="w-3.5 h-3.5 text-violet-400" /> Connected Mailboxes
          </div>
          <div className="text-2xl font-extrabold text-white mt-1">{accounts.length}</div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-zinc-800 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab("hot")}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer ${
            activeTab === "hot"
              ? "bg-amber-500/20 text-amber-200 border border-amber-500/40"
              : "bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200"
          }`}
        >
          <Flame className="w-3.5 h-3.5" />
          <span>Hot Replies Inbox ({hotReplies.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("campaigns")}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer ${
            activeTab === "campaigns"
              ? "bg-emerald-500/20 text-emerald-200 border border-emerald-500/40"
              : "bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200"
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Niche Campaigns &amp; Angles ({campaigns.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("sequences")}
          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition cursor-pointer ${
            activeTab === "sequences"
              ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
              : "bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200"
          }`}
        >
          <Inbox className="w-3.5 h-3.5" />
          <span>Sequence Log &amp; Mailboxes ({enrollments.length})</span>
        </button>
      </div>

      {/* TAB 1: Hot Replies Inbox */}
      {activeTab === "hot" && (
        <div className="space-y-4">
          {hotReplies.length === 0 ? (
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-10 text-center space-y-2">
              <Inbox className="w-8 h-8 text-zinc-600 mx-auto" />
              <div className="text-sm font-bold text-zinc-200">No pending Hot Replies in {market?.name || "this niche"}</div>
              <p className="text-xs text-zinc-400 max-w-md mx-auto">
                Whenever a prospect replies to an Instantly sequence, automation stops immediately and positive/question replies land right here for your personal human reply.
              </p>
            </div>
          ) : (
            hotReplies.map((item) => (
              <div
                key={item.id}
                className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-5 space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link
                        href={`/company/${item.companyId}`}
                        className="text-base font-extrabold text-white hover:text-emerald-300 flex items-center gap-1"
                      >
                        <span>{item.companyName}</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </Link>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                          SENTIMENT_BADGE[item.replySentiment] || SENTIMENT_BADGE.NONE
                        }`}
                      >
                        {item.replySentiment}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-cyan-500/10 text-cyan-300 border-cyan-500/30">
                        Sequence Auto-Paused
                      </span>
                      {item.offerAngle && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-zinc-900 text-zinc-300 border border-zinc-800">
                          Angle: {item.offerAngle}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-400 mt-1">
                      {item.recipientName || "Prospect"} &bull; {item.recipientEmail}
                      {item.companyCity || item.companyState ? ` • ${[item.companyCity, item.companyState].filter(Boolean).join(", ")}` : ""}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={replyingId === item.id}
                      onClick={() => handleDisposition(item.id, "resolve")}
                      className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-semibold text-zinc-200 flex items-center gap-1.5 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Mark Resolved</span>
                    </button>
                    <button
                      type="button"
                      disabled={replyingId === item.id}
                      onClick={() => handleDisposition(item.id, "dnc")}
                      className="px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-semibold text-rose-200 flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldBan className="w-3.5 h-3.5" />
                      <span>DNC / Block</span>
                    </button>
                  </div>
                </div>

                <div className="rounded-xl bg-zinc-900/80 border border-zinc-800 p-3.5 text-xs text-zinc-200 whitespace-pre-wrap">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-1">
                    {item.replySubject || "Prospect Reply"}
                  </div>
                  {item.replyPreview || "Reply text synced from Instantly."}
                </div>

                <div className="space-y-2">
                  <textarea
                    rows={3}
                    value={replyDrafts[item.id] || ""}
                    onChange={(e) =>
                      setReplyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder="Write your human reply (never auto-AI generated)..."
                    className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3.5 py-2.5 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/50"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={replyingId === item.id}
                      onClick={() => handleSendHumanReply(item.id)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold transition cursor-pointer disabled:opacity-50"
                    >
                      {replyingId === item.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>Send Human Reply</span>
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 2: Niche Campaigns & Angles */}
      {activeTab === "campaigns" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleCreateOrLink}
            className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-5 space-y-4 h-fit"
          >
            <div className="flex items-center gap-2 text-sm font-bold text-white">
              <Plus className="w-4 h-4 text-emerald-400" />
              <span>Link or Create Niche Campaign</span>
            </div>
            <p className="text-xs text-zinc-400">
              Every campaign is isolated to <strong>{market?.name || "active niche"}</strong> with Hormozi A/B Offer Angle tracking.
            </p>

            {remoteCampaigns.length > 0 && (
              <div>
                <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                  Link Existing Instantly Campaign (Optional)
                </label>
                <select
                  value={remoteCampId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setRemoteCampId(id);
                    const found = remoteCampaigns.find((c) => c.id === id);
                    if (found?.name) setCampName(found.name);
                  }}
                  className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500/50"
                >
                  <option value="">-- Create Brand New Instantly Campaign --</option>
                  {remoteCampaigns.map((rc) => (
                    <option key={rc.id} value={rc.id}>
                      {rc.name} ({rc.id.slice(0, 8)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                Campaign Name
              </label>
              <input
                type="text"
                value={campName}
                onChange={(e) => setCampName(e.target.value)}
                required
                className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500/50"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                Hormozi Offer Angle (A/B Tag)
              </label>
              <input
                type="text"
                value={offerAngle}
                onChange={(e) => setOfferAngle(e.target.value)}
                placeholder="e.g. Angle A: Missed-Call Audit"
                className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                Lead Magnet Hook
              </label>
              <input
                type="text"
                value={leadMagnet}
                onChange={(e) => setLeadMagnet(e.target.value)}
                placeholder="e.g. Free 2-Min Call Workflow Audit"
                className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-zinc-300 mb-1">
                Daily Send Limit
              </label>
              <input
                type="number"
                min={5}
                max={250}
                value={dailyLimit}
                onChange={(e) => setDailyLimit(Number(e.target.value) || 30)}
                className="w-full rounded-xl bg-zinc-900 border border-zinc-800 px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500/50"
              />
            </div>

            <button
              type="submit"
              disabled={creatingCamp || (!configured && !remoteCampId)}
              className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {creatingCamp ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              <span>{remoteCampId ? "Link Campaign to Niche" : "Create & Link Instantly Campaign"}</span>
            </button>
          </form>

          <div className="lg:col-span-2 space-y-4">
            {campaigns.length === 0 ? (
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-10 text-center space-y-2">
                <Mail className="w-8 h-8 text-zinc-600 mx-auto" />
                <div className="text-sm font-bold text-zinc-200">
                  No campaigns mapped to {market?.name || "active niche"} yet
                </div>
                <p className="text-xs text-zinc-400">
                  Create or link an Instantly campaign on the left to start pushing verified {market?.name || ""} leads automatically.
                </p>
              </div>
            ) : (
              campaigns.map((camp) => (
                <div
                  key={camp.id}
                  className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-5 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-base font-extrabold text-white">{camp.name}</h3>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            STATUS_BADGE[camp.status] || STATUS_BADGE.ACTIVE
                          }`}
                        >
                          {camp.status}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2 mt-1.5 text-[11px] text-zinc-400">
                        {camp.offerAngle && (
                          <span className="px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300">
                            Angle: {camp.offerAngle}
                          </span>
                        )}
                        {camp.leadMagnet && (
                          <span className="px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300">
                            Magnet: {camp.leadMagnet}
                          </span>
                        )}
                        <span>Daily Cap: {camp.dailyLimit}/day</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={togglingId === camp.id}
                        onClick={() => handleToggleCampaign(camp.id, camp.status)}
                        className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-semibold text-zinc-200 flex items-center gap-1.5 cursor-pointer"
                      >
                        {camp.status === "ACTIVE" ? (
                          <>
                            <Pause className="w-3.5 h-3.5 text-amber-400" />
                            <span>Pause</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Activate</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={enrollingId === camp.id || enrollableCount === 0 || !configured}
                        onClick={() => handleEnroll(camp.id)}
                        className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {enrollingId === camp.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Users className="w-3.5 h-3.5" />
                        )}
                        <span>Push Leads (Up to 50 / {enrollableCount})</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-5 gap-2 pt-3 border-t border-zinc-800/80 text-center">
                    <div className="rounded-xl bg-zinc-900/60 p-2.5">
                      <div className="text-[10px] uppercase text-zinc-400">Sent</div>
                      <div className="text-sm font-extrabold text-white mt-0.5">{camp.sentCount}</div>
                    </div>
                    <div className="rounded-xl bg-zinc-900/60 p-2.5">
                      <div className="text-[10px] uppercase text-zinc-400">Opens</div>
                      <div className="text-sm font-extrabold text-cyan-300 mt-0.5">{camp.openCount}</div>
                    </div>
                    <div className="rounded-xl bg-zinc-900/60 p-2.5">
                      <div className="text-[10px] uppercase text-zinc-400">Replies</div>
                      <div className="text-sm font-extrabold text-amber-300 mt-0.5">{camp.replyCount}</div>
                    </div>
                    <div className="rounded-xl bg-zinc-900/60 p-2.5">
                      <div className="text-[10px] uppercase text-zinc-400">Positive</div>
                      <div className="text-sm font-extrabold text-emerald-300 mt-0.5">{camp.positiveReplyCount}</div>
                    </div>
                    <div className="rounded-xl bg-zinc-900/60 p-2.5">
                      <div className="text-[10px] uppercase text-zinc-400">Bounced</div>
                      <div className="text-sm font-extrabold text-rose-300 mt-0.5">{camp.bounceCount}</div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Sequence Log & Mailboxes */}
      {activeTab === "sequences" && (
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2">
            {["ALL", "ACTIVE", "PAUSED_REPLIED", "BOOKED", "UNSUBSCRIBED", "BOUNCED"].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setSeqFilter(st)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                  seqFilter === st
                    ? "bg-zinc-800 text-white border-zinc-600"
                    : "bg-zinc-950 text-zinc-400 border-zinc-800 hover:text-zinc-200"
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-800 text-[11px] uppercase text-zinc-400">
                <tr>
                  <th className="py-3 px-4">Company &amp; Contact</th>
                  <th className="py-3 px-4">Angle</th>
                  <th className="py-3 px-4">State</th>
                  <th className="py-3 px-4">Engagement</th>
                  <th className="py-3 px-4">Stop / Sync Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {filteredSequences.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-zinc-500">
                      No enrolled leads matching {seqFilter} in this niche.
                    </td>
                  </tr>
                ) : (
                  filteredSequences.map((row) => (
                    <tr key={row.id} className="hover:bg-zinc-900/40">
                      <td className="py-3 px-4">
                        <Link href={`/company/${row.companyId}`} className="font-bold text-white hover:text-emerald-300">
                          {row.companyName}
                        </Link>
                        <div className="text-[11px] text-zinc-400">{row.recipientEmail}</div>
                      </td>
                      <td className="py-3 px-4 text-zinc-300">{row.offerAngle || "Default"}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            STATUS_BADGE[row.status] || STATUS_BADGE.ACTIVE
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-zinc-300">
                        Opens: {row.openCount} &bull; Clicks: {row.clickCount}
                      </td>
                      <td className="py-3 px-4 text-zinc-400">
                        {row.pauseReason || "Sequence active"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-5 space-y-3">
            <h3 className="text-sm font-bold text-white">Instantly Connected Sending Mailboxes</h3>
            {accounts.length === 0 ? (
              <p className="text-xs text-zinc-400">
                No sending accounts connected yet in Instantly (`My Organization`).
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {accounts.map((acc) => (
                  <div
                    key={acc.email}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3.5 text-xs space-y-1"
                  >
                    <div className="font-bold text-white truncate">{acc.email}</div>
                    <div className="text-zinc-400 flex items-center justify-between">
                      <span>Warmup: {String(acc.warmup_status ?? "Check dashboard")}</span>
                      <span>Score: {acc.stat_warmup_score ?? acc.warmup_score ?? "—"}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
