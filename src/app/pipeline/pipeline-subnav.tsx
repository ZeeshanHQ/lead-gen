"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Layers, Target, Users, Clock, BarChart3, RefreshCw, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/pipeline", label: "Deals Kanban", icon: Layers, exact: true },
  { href: "/pipeline/funnel", label: "Funnel Overview", icon: Target },
  { href: "/pipeline/callers", label: "Caller Leaderboard", icon: Users },
  { href: "/pipeline/timing", label: "Timing & Velocity", icon: Clock },
  { href: "/pipeline/sources", label: "Sources & ROI", icon: BarChart3 },
];

export function PipelineSubNav({
  nicheName,
  activeDealsCount,
  lifetimeDialsCount,
}: {
  nicheName: string;
  activeDealsCount: number;
  lifetimeDialsCount: number;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);
  const [optimisticHref, setOptimisticHref] = useState<string | null>(null);

  useEffect(() => {
    setOptimisticHref(null);
  }, [pathname]);

  const effectivePath = optimisticHref || pathname;

  const handleRefresh = () => {
    setRefreshing(true);
    router.refresh();
    setTimeout(() => setRefreshing(false), 650);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-lg font-bold tracking-tight text-white sm:text-xl">
              Pipeline &amp; Funnel
            </h1>
            <span className="inline-flex items-center rounded-full border border-[#27272a] bg-[#111114] px-2.5 py-0.5 text-[10px] font-semibold text-zinc-300">
              {nicheName}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Lifetime DB Synced ({lifetimeDialsCount.toLocaleString()} dials · {activeDealsCount} deals)
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            Lifetime CRM deal pipeline, cold caller scorecards, pickup timing windows, and multi-niche ROI attribution.
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#27272a] bg-[#111114] px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-[#18181b] disabled:opacity-50 cursor-pointer shrink-0"
        >
          {refreshing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />
          )}
          <span>{refreshing ? "Refreshing…" : "Refresh Live Data"}</span>
        </button>
      </div>

      <nav
        aria-label="Pipeline and Funnel sections"
        className="-mx-4 overflow-x-auto border-b border-[#1f1f23] px-4 sm:mx-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <div className="flex min-w-max gap-1">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = tab.exact ? effectivePath === tab.href : effectivePath.startsWith(tab.href);
            const loadingThis = optimisticHref === tab.href && pathname !== tab.href;
            return (
              <Link
                key={tab.href}
                href={tab.href}
                prefetch={true}
                onClick={() => setOptimisticHref(tab.href)}
                className={cn(
                  "relative flex items-center gap-2 whitespace-nowrap px-3 py-2.5 text-xs font-semibold transition-colors",
                  active ? "text-white" : "text-zinc-500 hover:text-zinc-200"
                )}
              >
                {loadingThis ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                ) : (
                  <Icon className={cn("h-3.5 w-3.5", active ? "text-emerald-400" : "")} />
                )}
                <span>{tab.label}</span>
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
