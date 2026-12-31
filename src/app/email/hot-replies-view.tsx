"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Flame,
  Send,
  ShieldBan,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Inbox,
  Mail,
  Clock,
} from "lucide-react";
import { handleHotReplyDispositionAction, sendHumanReplyAction } from "./actions";
import type { EmailWorkspaceData } from "./email-types";
import {
  Banner,
  btnGhost,
  btnPrimary,
  Card,
  EmptyState,
  inputCls,
  Pill,
  prettyStatus,
  SENTIMENT_STYLE,
  StatTile,
  timeAgo,
} from "./email-ui";

export function HotRepliesView({ data }: { data: EmailWorkspaceData }) {
  const router = useRouter();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [filter, setFilter] = useState<"ALL" | "POSITIVE" | "QUESTION">("ALL");

  const waiting = data.hotReplies;
  const filtered = useMemo(
    () => (filter === "ALL" ? waiting : waiting.filter((r) => r.replySentiment === filter)),
    [waiting, filter]
  );

  const handled = useMemo(
    () =>
      data.enrollments
        .filter((e) => e.humanRepliedAt || (e.replySentiment !== "NONE" && !e.needsOwnerReply))
        .slice(0, 8),
    [data.enrollments]
  );

  const send = async (id: string) => {
    const text = (drafts[id] || "").trim();
    if (!text) {
      setBanner({ kind: "err", text: "Write your reply first." });
      return;
    }
    setBusyId(id);
    setBanner(null);
    try {
      const res = await sendHumanReplyAction({ enrollmentId: id, replyText: text });
      if (res.ok) {
        setDrafts((p) => ({ ...p, [id]: "" }));
        setBanner({ kind: "ok", text: "Reply sent in the original Instantly thread." });
        router.refresh();
      } else {
        setBanner({ kind: "err", text: res.error || "Could not send reply." });
      }
    } finally {
      setBusyId(null);
    }
  };

  const dispose = async (id: string, mode: "resolve" | "dnc") => {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await handleHotReplyDispositionAction({ enrollmentId: id, mode });
      if (res.ok) {
        setBanner({
          kind: "ok",
          text:
            mode === "dnc"
              ? "Added to global DNC and Instantly blocklist. Sequence stopped."
              : "Thread marked as resolved.",
        });
        router.refresh();
      } else {
        setBanner({ kind: "err", text: res.error || "Action failed." });
      }
    } finally {
      setBusyId(null);
    }
  };

  const positive = waiting.filter((w) => w.replySentiment === "POSITIVE").length;
  const questions = waiting.filter((w) => w.replySentiment === "QUESTION").length;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="Waiting for you"
          value={waiting.length}
          hint="Human answer required"
          tone="amber"
          icon={<Flame className="h-4 w-4" />}
        />
        <StatTile label="Positive" value={positive} tone="emerald" hint="Ready to book" />
        <StatTile label="Questions" value={questions} tone="sky" hint="Need an answer" />
        <StatTile
          label="Enrolled leads"
          value={data.enrollments.length}
          hint={`${data.enrollableCount} more ready to push`}
          icon={<Mail className="h-4 w-4" />}
        />
      </div>

      {banner && <Banner kind={banner.kind}>{banner.text}</Banner>}

      <div className="flex flex-wrap items-center gap-2">
        {(["ALL", "POSITIVE", "QUESTION"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={
              filter === f
                ? "rounded-full border border-zinc-600 bg-zinc-800 px-3 py-1 text-[11px] font-semibold text-white cursor-pointer"
                : "rounded-full border border-[#27272a] bg-[#0c0c0e] px-3 py-1 text-[11px] font-semibold text-zinc-500 hover:text-zinc-200 cursor-pointer"
            }
          >
            {f === "ALL" ? "All" : prettyStatus(f)}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Inbox className="h-5 w-5" />}
          title="Inbox zero — nothing waiting on you"
          body={`When a prospect in ${
            data.market?.name || "this niche"
          } replies positively or asks a question, their sequence stops automatically and the thread appears here. Nothing is ever auto-answered.`}
        />
      ) : (
        <div className="space-y-4">
          {filtered.map((item) => (
            <Card key={item.id} className="overflow-hidden">
              <div className="flex flex-col gap-3 border-b border-[#1f1f23] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={`/company/${item.companyId}`}
                      className="inline-flex items-center gap-1 text-sm font-semibold text-white hover:text-emerald-300"
                    >
                      <span className="truncate">{item.companyName}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </Link>
                    <Pill className={SENTIMENT_STYLE[item.replySentiment] || SENTIMENT_STYLE.NONE}>
                      {prettyStatus(item.replySentiment)}
                    </Pill>
                    <Pill className="border-sky-500/25 bg-sky-500/10 text-sky-300">
                      Sequence paused
                    </Pill>
                    {item.offerAngle && (
                      <Pill className="border-[#27272a] bg-[#111114] text-zinc-400">
                        {item.offerAngle}
                      </Pill>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                    <span>
                      {item.recipientName || "Prospect"} · {item.recipientEmail}
                    </span>
                    {(item.companyCity || item.companyState) && (
                      <span>{[item.companyCity, item.companyState].filter(Boolean).join(", ")}</span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {timeAgo(item.lastEventAt)}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => dispose(item.id, "resolve")}
                    className={btnGhost}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    Resolve
                  </button>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => dispose(item.id, "dnc")}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldBan className="h-3.5 w-3.5" />
                    Block
                  </button>
                </div>
              </div>

              <div className="space-y-3 px-4 py-4">
                <div className="rounded-lg border border-[#1f1f23] bg-[#111114] p-3.5">
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    {item.replySubject || "Prospect reply"}
                  </div>
                  <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-200">
                    {item.replyPreview || "Reply text synced from Instantly."}
                  </p>
                </div>

                <textarea
                  rows={3}
                  value={drafts[item.id] || ""}
                  onChange={(e) => setDrafts((p) => ({ ...p, [item.id]: e.target.value }))}
                  placeholder="Write your personal reply…"
                  className={inputCls + " resize-y"}
                />
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] text-zinc-600">
                    Sent from the same mailbox, in the same thread.
                  </span>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => send(item.id)}
                    className={btnPrimary}
                  >
                    {busyId === item.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    Send reply
                  </button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {handled.length > 0 && (
        <Card>
          <div className="border-b border-[#1f1f23] px-4 py-3 text-xs font-semibold text-zinc-300">
            Recently handled
          </div>
          <ul className="divide-y divide-[#1f1f23]">
            {handled.map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs">
                <div className="min-w-0">
                  <Link
                    href={`/company/${h.companyId}`}
                    className="font-medium text-zinc-200 hover:text-emerald-300 truncate"
                  >
                    {h.companyName}
                  </Link>
                  <div className="truncate text-[11px] text-zinc-500">{h.recipientEmail}</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Pill className={SENTIMENT_STYLE[h.replySentiment] || SENTIMENT_STYLE.NONE}>
                    {prettyStatus(h.replySentiment)}
                  </Pill>
                  <span className="hidden text-[11px] text-zinc-600 sm:inline">
                    {timeAgo(h.humanRepliedAt || h.lastEventAt)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
