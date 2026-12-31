"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Play, Pause, Users, Loader2, Megaphone } from "lucide-react";
import {
  enrollMarketLeadsAction,
  linkOrCreateCampaignAction,
  toggleCampaignStatusAction,
} from "../actions";
import type { EmailWorkspaceData } from "../email-types";
import {
  Banner,
  btnGhost,
  btnPrimary,
  Card,
  CardHeader,
  EmptyState,
  inputCls,
  Pill,
  pct,
  STATUS_STYLE,
} from "../email-ui";

export function CampaignsView({ data }: { data: EmailWorkspaceData }) {
  const router = useRouter();
  const { market, campaigns, remoteCampaigns, configured, enrollableCount } = data;

  const [name, setName] = useState(market ? `${market.name} — Outbound` : "Niche Outbound");
  const [remoteId, setRemoteId] = useState("");
  const [angle, setAngle] = useState("");
  const [magnet, setMagnet] = useState("");
  const [dailyLimit, setDailyLimit] = useState(30);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const linkedIds = new Set(campaigns.map((c) => c.instantlyCampaignId));
  const linkable = remoteCampaigns.filter((rc) => !linkedIds.has(rc.id));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setBanner(null);
    try {
      const res = await linkOrCreateCampaignAction({
        name,
        instantlyCampaignId: remoteId || undefined,
        offerAngle: angle || undefined,
        leadMagnet: magnet || undefined,
        dailyLimit,
      });
      if (res.ok) {
        setBanner({ kind: "ok", text: `"${res.campaign?.name}" is now mapped to ${market?.name}.` });
        setRemoteId("");
        setAngle("");
        setMagnet("");
        router.refresh();
      } else {
        setBanner({ kind: "err", text: res.error || "Could not save campaign." });
      }
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (id: string, status: string) => {
    setBusyId(id);
    setBanner(null);
    try {
      const target = status === "ACTIVE" ? "PAUSED" : "ACTIVE";
      const res = await toggleCampaignStatusAction({ campaignId: id, targetState: target });
      if (res.ok) {
        setBanner({ kind: "ok", text: `Campaign ${target === "ACTIVE" ? "activated" : "paused"}.` });
        router.refresh();
      } else {
        setBanner({ kind: "err", text: res.error || "Could not change status." });
      }
    } finally {
      setBusyId(null);
    }
  };

  const enroll = async (id: string) => {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await enrollMarketLeadsAction({ campaignId: id, limit: 50 });
      if (res.ok) {
        setBanner({
          kind: "ok",
          text: `Pushed ${res.enrolledCount} leads into the sequence. ${res.skippedCount} skipped (duplicate, DNC, or no valid email).${
            res.errors.length ? ` ${res.errors.length} failed.` : ""
          }`,
        });
        router.refresh();
      } else {
        setBanner({ kind: "err", text: res.error || "Enrollment failed." });
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <div className="space-y-5 lg:col-span-1">
        <Card>
          <CardHeader
            title="Map a campaign to this niche"
            subtitle={`Isolated to ${market?.name || "the active niche"}`}
            icon={<Plus className="h-4 w-4" />}
          />
          <form onSubmit={submit} className="space-y-3.5 p-4">
            {linkable.length > 0 && (
              <div>
                <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                  Link existing Instantly campaign
                </label>
                <select
                  value={remoteId}
                  onChange={(e) => {
                    setRemoteId(e.target.value);
                    const f = linkable.find((c) => c.id === e.target.value);
                    if (f?.name) setName(f.name);
                  }}
                  className={inputCls}
                >
                  <option value="">Create a new campaign instead</option>
                  {linkable.map((rc) => (
                    <option key={rc.id} value={rc.id}>
                      {rc.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} required className={inputCls} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Offer angle (A/B tag)
              </label>
              <input
                value={angle}
                onChange={(e) => setAngle(e.target.value)}
                placeholder="e.g. Missed-call audit"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">Lead magnet</label>
              <input
                value={magnet}
                onChange={(e) => setMagnet(e.target.value)}
                placeholder="e.g. Free 2-minute workflow audit"
                className={inputCls}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-zinc-400">
                Daily send limit
              </label>
              <input
                type="number"
                min={5}
                max={250}
                value={dailyLimit}
                onChange={(e) => setDailyLimit(Number(e.target.value) || 30)}
                className={inputCls}
              />
            </div>
            <button
              type="submit"
              disabled={saving || (!configured && !remoteId)}
              className={btnPrimary + " w-full"}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              {remoteId ? "Link campaign" : "Create & link campaign"}
            </button>
          </form>
        </Card>
      </div>

      <div className="space-y-4 lg:col-span-2">
        {banner && <Banner kind={banner.kind}>{banner.text}</Banner>}

        {campaigns.length === 0 ? (
          <EmptyState
            icon={<Megaphone className="h-5 w-5" />}
            title={`No campaigns mapped to ${market?.name || "this niche"} yet`}
            body="Create or link one on the left. Each niche gets its own campaigns, so callers and sequences never mix across niches."
          />
        ) : (
          campaigns.map((c) => (
            <Card key={c.id}>
              <div className="flex flex-col gap-3 border-b border-[#1f1f23] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-sm font-semibold text-white">{c.name}</h3>
                    <Pill className={STATUS_STYLE[c.status] || STATUS_STYLE.ACTIVE}>{c.status}</Pill>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                    {c.offerAngle && <span>Angle: {c.offerAngle}</span>}
                    {c.leadMagnet && <span>Magnet: {c.leadMagnet}</span>}
                    <span>{c.dailyLimit}/day</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === c.id}
                    onClick={() => toggle(c.id, c.status)}
                    className={btnGhost}
                  >
                    {c.status === "ACTIVE" ? (
                      <Pause className="h-3.5 w-3.5 text-amber-400" />
                    ) : (
                      <Play className="h-3.5 w-3.5 text-emerald-400" />
                    )}
                    {c.status === "ACTIVE" ? "Pause" : "Activate"}
                  </button>
                  <button
                    type="button"
                    disabled={busyId === c.id || enrollableCount === 0 || !configured}
                    onClick={() => enroll(c.id)}
                    className={btnPrimary}
                  >
                    {busyId === c.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Users className="h-3.5 w-3.5" />
                    )}
                    Push leads ({Math.min(50, enrollableCount)})
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-px bg-[#1f1f23] sm:grid-cols-5">
                {[
                  { l: "Sent", v: c.sentCount, s: "" },
                  { l: "Opens", v: c.openCount, s: pct(c.openCount, c.sentCount) },
                  { l: "Replies", v: c.replyCount, s: pct(c.replyCount, c.sentCount) },
                  { l: "Positive", v: c.positiveReplyCount, s: pct(c.positiveReplyCount, c.replyCount) },
                  { l: "Bounced", v: c.bounceCount, s: pct(c.bounceCount, c.sentCount) },
                ].map((m) => (
                  <div key={m.l} className="bg-[#0c0c0e] px-4 py-3">
                    <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                      {m.l}
                    </div>
                    <div className="mt-1 flex items-baseline gap-1.5">
                      <span className="text-lg font-bold tabular-nums text-white">{m.v}</span>
                      {m.s && <span className="text-[11px] text-zinc-500">{m.s}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
