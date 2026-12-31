"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Flame, Megaphone, Inbox, Activity, Server, RefreshCw, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { syncInstantlyNowAction } from "./actions";
import { Pill } from "./email-ui";

const TABS = [
  { href: "/email", label: "Hot Replies", icon: Flame, exact: true },
  { href: "/email/campaigns", label: "Campaigns", icon: Megaphone },
  { href: "/email/sequences", label: "Sequences", icon: Inbox },
  { href: "/email/analytics", label: "Analytics", icon: Activity },
  { href: "/email/mailboxes", label: "Mailboxes", icon: Server },
];

export function EmailSubNav({
  hotCount,
  configured,
  nicheName,
}: {
  hotCount: number;
  configured: boolean;
  nicheName: string;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [syncing, setSyncing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const sync = async () => {
    setSyncing(true);
    setNote(null);
    try {
      const res = await syncInstantlyNowAction();
      setNote(
        res.ok
          ? `Synced • ${res.repliesProcessed} new repl${res.repliesProcessed === 1 ? "y" : "ies"}, ${res.sequencesPaused} paused`
          : res.error || "Sync failed"
      );
      if (res.ok) router.refresh();
    } finally {
      setSyncing(false);
      setTimeout(() => setNote(null), 6000);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-bold tracking-tight text-white sm:text-xl">
              Email &amp; Replies
            </h1>
            <Pill className="border-[#27272a] bg-[#111114] text-zinc-300">{nicheName}</Pill>
            <Pill
              className={
                configured
                  ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-300"
                  : "border-rose-500/25 bg-rose-500/10 text-rose-300"
              }
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  configured ? "bg-emerald-400" : "bg-rose-400"
                )}
              />
              {configured ? "Instantly connected" : "API key missing"}
            </Pill>
            <Pill className="border-violet-500/25 bg-violet-500/10 text-violet-300">Owner only</Pill>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Automated cold sequences stop the moment a prospect replies, books, or opts out. Warm
            replies come to you for a human answer.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {note && <span className="hidden text-[11px] text-zinc-400 md:inline">{note}</span>}
          <button
            type="button"
            onClick={sync}
            disabled={syncing || !configured}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#27272a] bg-[#111114] px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-[#18181b] disabled:opacity-50 cursor-pointer"
          >
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>{syncing ? "Syncing…" : "Sync now"}</span>
          </button>
        </div>
      </div>

      <nav
        aria-label="Email sections"
        className="-mx-4 overflow-x-auto border-b border-[#1f1f23] px-4 sm:mx-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex min-w-max gap-1">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = tab.exact ? pathname === tab.href : pathname.startsWith(tab.href);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={cn(
                  "relative flex items-center gap-2 whitespace-nowrap px-3 py-2.5 text-xs font-semibold transition-colors",
                  active ? "text-white" : "text-zinc-500 hover:text-zinc-200"
                )}
              >
                <Icon className={cn("h-3.5 w-3.5", active ? "text-emerald-400" : "")} />
                <span>{tab.label}</span>
                {tab.href === "/email" && hotCount > 0 && (
                  <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-1.5 text-[10px] font-bold text-amber-300">
                    {hotCount}
                  </span>
                )}
                {active && (
                  <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-emerald-400" />
                )}
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
