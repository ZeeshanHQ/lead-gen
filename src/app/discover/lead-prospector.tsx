"use client";

import React, { useState, useEffect, useRef, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Zap,
  MapPin,
  ShieldCheck,
  Search,
  ExternalLink,
  Phone,
  User,
  CheckCircle,
  SlidersHorizontal,
  ChevronDown,
  ChevronUp,
  Loader2,
  ArrowRight,
  Copy,
  Check,
  Building,
  FileText,
  AlertCircle,
  Users,
  Mail,
  Globe,
  Plus,
  X,
  Terminal,
  Database,
  Key,
  CheckCircle2,
  Info,
  Sparkles,
  Bot,
  Play,
  RefreshCw,
} from "lucide-react";
import {
  runLeadDiscoveryAction,
  startLeadDiscoveryAction,
  getDiscoveryProgressAction,
  getLatestReviewLeadsAction,
  quickApproveLeadAction,
  approveAllReviewLeadsAction,
  quickRejectLeadAction,
  updateRuleTargetingAction,
  getActiveRulesForDiscoveryAction,
  saveSearchApiKeyAction,
  getTavilyStatusAction,
  purgeJunkAndOptimizeStorageAction,
  saveIcpPresetAction,
  deleteIcpPresetAction,
  parseIcpBriefAction,
  getAutopilotDashboardAction,
  saveAutopilotConfigAction,
  triggerAutopilotNowAction,
  type SavedIcpPreset,
} from "./actions";
import type { AutopilotDashboardSnapshot } from "@/server/research/autopilot";
import type { CallerAutopilotTarget, LeadAutopilotConfig } from "@/server/domain/autopilot";
import { switchMarketAction } from "@/app/actions/tenant";
import { autoDistributeLeadsAction } from "@/app/caller/actions";
import { CandidateForm } from "./candidate-form";
import { EvidenceDrawer } from "@/components/evidence-drawer";
import { DiscoveryTerminal, type TerminalCounters } from "./discovery-terminal";
import { getFilteredPresetsForMarket, ALL_INTENT_PRESETS, type IntentPreset } from "./presets";
import type { TelemetryLogEntry } from "@/server/research/telemetry";
import { GATE_FIELDS, GATE_META, resolveGate, emptyGate, type GateField, type LeadGate } from "@/server/domain/gate";
import type { TeamMember } from "@/server/domain/team";
import type { MarketView } from "@/server/repo/markets";

interface LeadItem {
  id: string;
  name: string;
  city: string | null;
  state: string | null;
  website: string | null;
  phoneDisplay: string | null;
  status?: string;
  icpScore: number | null;
  owner: { name: string | null; title: string | null; verified: boolean } | null;
  best?: {
    name: string | null;
    title: string | null;
    phone: string | null;
    email: string | null;
    grade: string;
  };
  facts: Record<string, { value: string } | undefined>;
  evidenceCount: number;
  researchSummary?: string | null;
  notes?: string | null;
  assignedMemberId?: string | null;
  assignedMemberName?: string | null;
}

interface RunSummary {
  totalScanned: number;
  qualifiedCount: number;
  rejectedCount: number;
  crmReadyCount: number;
}

export function LeadProspector({
  activeMarket,
  allMarkets = [],
  initialRule,
  initialGate,
  initialLeads = [],
  initialTotalCount = 0,
  initialCrmReadyCount = 0,
  initialSavedPresets = [],
  initialAutopilot = null,
  canEditRules = true,
  isOwnerOrManager = false,
  allMembers = [],
}: {
  activeMarket?: {
    id: string;
    key?: string;
    name: string;
    description: string;
    keywords: string[];
    category: string;
  };
  allMarkets?: MarketView[];
  initialRule?: any;
  initialGate?: LeadGate;
  initialLeads?: LeadItem[];
  initialTotalCount?: number;
  initialCrmReadyCount?: number;
  initialSavedPresets?: SavedIcpPreset[];
  initialAutopilot?: AutopilotDashboardSnapshot | null;
  canEditRules?: boolean;
  isOwnerOrManager?: boolean;
  allMembers?: TeamMember[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [targetCount, setTargetCount] = useState<number>(25);
  const [customCountInput, setCustomCountInput] = useState<string>("25");
  const [activeRule, setActiveRule] = useState<any>(initialRule ?? null);
  const [nicheInfo, setNicheInfo] = useState(activeMarket);
  const [gate, setGate] = useState<LeadGate>(() =>
    initialGate ? resolveGate(initialGate) : resolveGate(initialRule?.gate)
  );
  const [preferredGate, setPreferredGate] = useState<LeadGate>(() => ({
    ...emptyGate(),
    ...(initialRule?.preferredGate || {}),
    customMustHaves: Array.isArray(initialRule?.preferredGate?.customMustHaves)
      ? initialRule.preferredGate.customMustHaves
      : [],
  }));
  const [showCustomPrefInput, setShowCustomPrefInput] = useState(false);
  const [customPrefText, setCustomPrefText] = useState("");
  const [showCustomGateInput, setShowCustomGateInput] = useState(false);
  const [customGateText, setCustomGateText] = useState("");
  const [leads, setLeads] = useState<LeadItem[]>(initialLeads);
  const [totalReviewCount, setTotalReviewCount] = useState<number>(
    initialTotalCount || initialLeads.length
  );
  const [crmReadyCount, setCrmReadyCount] = useState<number>(
    initialCrmReadyCount || 0
  );
  const [copiedPhoneId, setCopiedPhoneId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);
  const [runSummary, setRunSummary] = useState<RunSummary | null>(null);
  const [distributing, setDistributing] = useState(false);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [selectedCallerId, setSelectedCallerId] = useState<string>("");
  const [evidenceCompanyId, setEvidenceCompanyId] = useState<string | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);

  // Quick targeting drawer/modal state
  const [isEditingFilters, setIsEditingFilters] = useState(false);
  const [editStates, setEditStates] = useState<string>(
    initialRule?.geography?.states?.length
      ? initialRule.geography.states.join(", ")
      : "TX"
  );
  const [editCities, setEditCities] = useState<string>(
    initialRule?.geography?.cities?.length
      ? initialRule.geography.cities.join(", ")
      : ""
  );
  const [editKeywords, setEditKeywords] = useState<string>(
    initialRule?.discovery?.keywords?.length
      ? initialRule.discovery.keywords.join(", ")
      : activeMarket?.keywords?.length
      ? activeMarket.keywords.join(", ")
      : activeMarket?.name
      ? `${activeMarket.name} companies, local specialists`
      : "Local businesses, official website"
  );
  const [editMinScore, setEditMinScore] = useState<number>(
    initialRule?.scoring?.minScore ?? 60
  );
  const [editMinEmployees, setEditMinEmployees] = useState<number | null>(
    initialRule?.size?.minEmployees ?? null
  );
  const [editMaxEmployees, setEditMaxEmployees] = useState<number | null>(
    initialRule?.size?.maxEmployees ?? null
  );
  const [editMinDoors, setEditMinDoors] = useState<number | null>(
    initialRule?.size?.minDoors ?? null
  );
  const [editBusinessType, setEditBusinessType] = useState<"both" | "commercial" | "residential">(
    initialRule?.businessType ?? "both"
  );
  const [editSubNiche, setEditSubNiche] = useState<string>(
    initialRule?.discovery?.subNiche ?? ""
  );
  const [editNegativeKeywords, setEditNegativeKeywords] = useState<string>(
    initialRule?.discovery?.negativeKeywords?.length
      ? initialRule.discovery.negativeKeywords.join(", ")
      : "web design, web development, digital marketing agency, seo agency, software vendor, directory"
  );
  const initialIsHvac =
    activeMarket?.key === "hvac" ||
    activeMarket?.category === "hvac" ||
    (activeMarket?.name || "").toLowerCase().includes("hvac");
  const [editTargetTitles, setEditTargetTitles] = useState<string>(
    initialRule?.contacts?.targetTitles?.length
      ? initialRule.contacts.targetTitles.join(", ")
      : initialIsHvac
      ? "Owner, Founder, President, Operations Manager, General Manager, Service Manager"
      : "Broker Owner, Founder, Managing Partner, Principal Broker, Director of Property Management"
  );
  const [selectedOfferings, setSelectedOfferings] = useState<string[]>(
    initialRule?.discovery?.serviceIntents?.length
      ? initialRule.discovery.serviceIntents
      : initialIsHvac
      ? ["replacement", "installation"]
      : []
  );
  const [savingFilters, setSavingFilters] = useState(false);

  // Live Discovery Console & Telemetry state
  const [isRunningDiscovery, setIsRunningDiscovery] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [terminalLogs, setTerminalLogs] = useState<TelemetryLogEntry[]>([]);
  const [showTerminal, setShowTerminal] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [liveCounters, setLiveCounters] = useState<TerminalCounters>({
    scanned: 0,
    inspected: 0,
    rejected: 0,
    approved: 0,
    target: 25,
  });
  const [selectedPresetGroup, setSelectedPresetGroup] = useState<string>("all");
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const presetSaveSeqRef = useRef<number>(0);
  const lastSyncedMarketIdRef = useRef<string | undefined>(activeMarket?.id);
  const timerIntervalRef = useRef<any>(null);
  const pollIntervalRef = useRef<any>(null);

  // Cleanup polling & timers on unmount
  useEffect(() => {
    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
      if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
    };
  }, []);

  // Manual URL accordion toggle
  const [showManualIntake, setShowManualIntake] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [isSavingKey, setIsSavingKey] = useState(false);
  const [keySaveSuccess, setKeySaveSuccess] = useState<string | null>(null);

  const [optimizingStorage, setOptimizingStorage] = useState(false);
  const [storageFeedback, setStorageFeedback] = useState<{
    ok: boolean;
    purgedCount: number;
    message: string;
  } | null>(null);

  const [tavilyStatus, setTavilyStatus] = useState<{
    isConfigured: boolean;
    maskedKey: string;
    enabled: boolean;
  } | null>(null);
  const [showTavilyDrawer, setShowTavilyDrawer] = useState(false);
  const [isCustomSubNicheMode, setIsCustomSubNicheMode] = useState<boolean>(() => {
    const sn = initialRule?.discovery?.subNiche ?? "";
    return Boolean(
      sn &&
        ![
          "",
          "property_management",
          "airbnb_str",
          "residential_real_estate",
          "commercial_real_estate",
          "hvac_replacement",
          "hvac_emergency",
          "commercial_hvac",
        ].includes(sn)
    );
  });

  const [savedPresets, setSavedPresets] = useState<SavedIcpPreset[]>(initialSavedPresets);
  const [showSavePresetInput, setShowSavePresetInput] = useState(false);
  const [presetLabelInput, setPresetLabelInput] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  // Smart Dynamic ICP Prompt Parser state
  const [showBriefParser, setShowBriefParser] = useState(false);
  const [icpBriefInput, setIcpBriefInput] = useState("");
  const [parsingBrief, setParsingBrief] = useState(false);

  // Autonomous 24/7 Auto-Pilot Replenishment state (Owner-only)
  const [autopilotSnap, setAutopilotSnap] = useState<AutopilotDashboardSnapshot | null>(initialAutopilot);
  const [autopilotDraft, setAutopilotDraft] = useState<LeadAutopilotConfig | null>(() => {
    if (!initialAutopilot) return null;
    const targetMap = new Map(initialAutopilot.config.targets.map((t) => [t.memberId, t]));
    const fullTargets: CallerAutopilotTarget[] = initialAutopilot.callers.map((c) => {
      const existing = targetMap.get(c.memberId);
      if (existing) return existing;
      return {
        memberId: c.memberId,
        memberName: c.memberName,
        enabled: false,
        marketId: c.allowedNicheIds?.[0] || activeMarket?.id || "",
        triggerBelowFresh: 0,
        targetBatchCount: 100,
        minIcpScore: 75,
        autoApproveToCrm: true,
        cooldownMinutes: 20,
        lastTriggeredAt: null,
        lastRunId: null,
        lastStatus: "IDLE",
        lastMessage: null,
      };
    });
    return {
      masterEnabled: initialAutopilot.config.masterEnabled,
      targets: fullTargets,
    };
  });
  const [savingAutopilot, setSavingAutopilot] = useState(false);
  const [autopilotSavedFeedback, setAutopilotSavedFeedback] = useState(false);
  const [runningAutopilotKey, setRunningAutopilotKey] = useState<string | null>(null);
  const [showAutopilotPanel, setShowAutopilotPanel] = useState<boolean>(() =>
    Boolean(
      initialAutopilot?.config?.masterEnabled ||
        initialAutopilot?.callers?.some((c) => c.freshCount === 0)
    )
  );

  const activeMarketKey = (
    nicheInfo?.key ||
    nicheInfo?.category ||
    "general"
  ).toLowerCase();
  const isHvacActive =
    activeMarketKey === "hvac" ||
    nicheInfo?.category === "hvac" ||
    (nicheInfo?.name || "").toLowerCase().includes("hvac");
  const isProductMarketingActive =
    activeMarketKey === "product_marketing" ||
    nicheInfo?.category === "product_marketing" ||
    (nicheInfo?.name || "").toLowerCase().includes("product marketing");
  const activeTenantId = (nicheInfo as any)?.tenantId || "tenant_main";
  const switchableMarkets = allMarkets
    .filter((m) => !m.tenantId || m.tenantId === activeTenantId || m.id === nicheInfo?.id)
    .sort((a, b) => {
      const rank = (k: string) =>
        k === "realestate" ? 0 : k === "product_marketing" ? 1 : k === "hvac" ? 2 : 3;
      return rank(a.key) - rank(b.key);
    });
  const formatMarketPillLabel = (m: MarketView) => {
    const k = (m.key || m.category || "").toLowerCase();
    if (k === "realestate") return "🏢 Real Estate";
    if (k === "product_marketing") return "🚀 Product Marketing";
    if (k === "hvac") return "❄️ HVAC";
    if (k === "airbnb_str") return "🏡 Airbnb & STR";
    if (k === "medical") return "🏥 Medical";
    return `🎯 ${m.name}`;
  };
  const assignableMembers = allMembers
    .filter((m) => m.status !== "SUSPENDED" && m.role !== "VIEWER")
    .filter((m) => {
      if (isProductMarketingActive) {
        return m.role === "PRODUCT_MARKETING" || m.role === "OWNER" || m.role === "ADMIN";
      }
      if (m.role === "PRODUCT_MARKETING") return false;
      if (
        m.role === "CALLER" &&
        m.nicheScope === "SELECTED" &&
        Array.isArray(m.allowedNicheIds) &&
        m.allowedNicheIds.length > 0 &&
        nicheInfo?.id
      ) {
        return m.allowedNicheIds.includes(nicheInfo.id) || m.allowedNicheIds.includes(activeMarketKey);
      }
      return true;
    });

  useEffect(() => {
    (async () => {
      try {
        const res = await getTavilyStatusAction();
        if (res.ok) {
          setTavilyStatus({
            isConfigured: Boolean(res.isConfigured),
            maskedKey: res.maskedKey || "",
            enabled: Boolean(res.enabled),
          });
        }
      } catch {}
    })();
  }, []);

  const handleOptimizeStorage = async () => {
    setOptimizingStorage(true);
    setStorageFeedback(null);
    try {
      const res = await purgeJunkAndOptimizeStorageAction();
      setOptimizingStorage(false);
      if (res.ok) {
        setStorageFeedback({
          ok: true,
          purgedCount: res.purgedCount ?? 0,
          message: res.message || "Supabase storage optimized.",
        });
      } else {
        setStorageFeedback({
          ok: false,
          purgedCount: 0,
          message: res.error || "Storage optimization failed.",
        });
      }
    } catch (err: any) {
      setOptimizingStorage(false);
      setStorageFeedback({
        ok: false,
        purgedCount: 0,
        message: err.message || "Storage optimization failed.",
      });
    }
  };

  const handleSaveCustomPreset = async () => {
    const label = presetLabelInput.trim();
    if (!label) return;
    setSavingPreset(true);
    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);

    const newPreset: SavedIcpPreset = {
      id: `icp_${Date.now()}`,
      label,
      marketKey: activeMarketKey,
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: editMinDoors,
      targetTitles: titlesArr,
      serviceOfferings: selectedOfferings,
      minScore: editMinScore,
      gate,
      preferredGate,
    };
    const res = await saveIcpPresetAction(activeMarketKey, newPreset);
    setSavingPreset(false);
    if (res.ok && res.presets) {
      setSavedPresets(res.presets);
      setPresetLabelInput("");
      setShowSavePresetInput(false);
      setSuccessBanner(`Saved "${label}" to your ${isHvacActive ? "HVAC" : "Real Estate"} ICP History for 1-click reuse.`);
    } else {
      setErrorMsg(res.error || "Failed to save preset");
    }
  };

  const handleDeleteCustomPreset = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await deleteIcpPresetAction(activeMarketKey, id);
    if (res.ok && res.presets) {
      setSavedPresets(res.presets);
    }
  };

  const handleApplySavedPreset = async (cp: SavedIcpPreset) => {
    setSelectedPresetId(cp.id);
    setEditStates((cp.states?.length ? cp.states : ["TX"]).join(", "));
    setEditCities((cp.cities || []).join(", "));
    setEditKeywords((cp.keywords || []).join(", "));
    setEditNegativeKeywords((cp.negativeKeywords || []).join(", "));
    setEditSubNiche(cp.subNiche || "");
    setEditBusinessType(cp.businessType || "both");
    setEditMinEmployees(cp.minEmployees ?? null);
    setEditMaxEmployees(cp.maxEmployees ?? null);
    setEditMinDoors(cp.minDoors ?? null);
    setEditTargetTitles((cp.targetTitles || []).join(", "));
    setSelectedOfferings(cp.serviceOfferings || []);
    setEditMinScore(cp.minScore ?? 60);
    const nextGate = cp.gate ? resolveGate(cp.gate) : gate;
    setGate(nextGate);
    const nextPrefGate: LeadGate = cp.preferredGate
      ? {
          ...emptyGate(),
          ...cp.preferredGate,
          customMustHaves: Array.isArray(cp.preferredGate.customMustHaves)
            ? cp.preferredGate.customMustHaves
            : [],
        }
      : preferredGate;
    setPreferredGate(nextPrefGate);
    setIsCustomSubNicheMode(
      Boolean(
        cp.subNiche &&
          ![
            "",
            "property_management",
            "airbnb_str",
            "residential_real_estate",
            "commercial_real_estate",
            "hvac_replacement",
            "hvac_emergency",
            "commercial_hvac",
          ].includes(cp.subNiche)
      )
    );
    setSuccessBanner(`Loaded saved ICP preset "${cp.label}".`);
    if (!canEditRules) return;
    const res = await updateRuleTargetingAction({
      states: cp.states?.length ? cp.states : ["TX"],
      cities: cp.cities || [],
      minScore: cp.minScore ?? 60,
      keywords: cp.keywords || [],
      negativeKeywords: cp.negativeKeywords || [],
      subNiche: cp.subNiche || "",
      businessType: cp.businessType || "both",
      minEmployees: cp.minEmployees ?? null,
      maxEmployees: cp.maxEmployees ?? null,
      minDoors: cp.minDoors ?? null,
      targetTitles: cp.targetTitles || [],
      serviceOfferings: cp.serviceOfferings || [],
      gate: nextGate,
      preferredGate: nextPrefGate,
    });
    if (res.ok && res.rule) {
      setActiveRule(res.rule);
      const refreshed = await getLatestReviewLeadsAction();
      if (refreshed.ok && refreshed.leads) {
        setLeads(refreshed.leads as any);
        setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
        setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
      }
    }
  };

  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;
    setIsSavingKey(true);
    setKeySaveSuccess(null);
    try {
      const res = await saveSearchApiKeyAction(apiKeyInput);
      if (res.ok) {
        setKeySaveSuccess("Tavily API key updated successfully! You can now launch lead discovery.");
        setTavilyStatus({
          isConfigured: true,
          maskedKey: `${apiKeyInput.trim().slice(0, 5)}••••••••${apiKeyInput.trim().slice(-4)}`,
          enabled: true,
        });
        setErrorMsg(null);
        setApiKeyInput("");
        setShowTavilyDrawer(false);
      } else {
        setErrorMsg(res.error || "Failed to save API key.");
      }
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to save API key.");
    } finally {
      setIsSavingKey(false);
    }
  };

  // Sync only when activeMarket.id actually changes (switching workspaces/niches)
  // so background revalidatePath calls never overwrite user's clicked preset or filter edits
  useEffect(() => {
    if (!activeMarket?.id || activeMarket.id === lastSyncedMarketIdRef.current) {
      return;
    }
    lastSyncedMarketIdRef.current = activeMarket.id;
    setNicheInfo(activeMarket);
    setSelectedPresetGroup("all");
    setSelectedPresetId("");

    if (initialRule) {
      setActiveRule(initialRule);
      const savedStates = initialRule.geography?.states || ["TX"];
      const savedCities = initialRule.geography?.cities || [];
      setEditStates(savedStates.join(", "));
      setEditCities(savedCities.join(", "));
      if (initialRule.discovery?.keywords?.length > 0) {
        setEditKeywords(initialRule.discovery.keywords.join(", "));
      } else if (activeMarket?.keywords?.length) {
        setEditKeywords(activeMarket.keywords.join(", "));
      }
      if (initialRule.discovery?.negativeKeywords?.length > 0) {
        setEditNegativeKeywords(initialRule.discovery.negativeKeywords.join(", "));
      }
      setEditBusinessType(initialRule.businessType ?? "both");
      setEditSubNiche(initialRule.discovery?.subNiche ?? "");
      setEditMinScore(initialRule.scoring?.minScore ?? 60);
      setEditMinEmployees(initialRule.size?.minEmployees ?? null);
      setEditMaxEmployees(initialRule.size?.maxEmployees ?? null);
      setEditMinDoors(initialRule.size?.minDoors ?? null);
      setGate(resolveGate(initialGate ?? initialRule.gate));
    }
    if (initialLeads) {
      setLeads(initialLeads);
      setTotalReviewCount(initialTotalCount ?? initialLeads.length);
      setCrmReadyCount(initialCrmReadyCount ?? initialLeads.length);
    }
  }, [activeMarket, initialRule, initialGate, initialLeads, initialTotalCount, initialCrmReadyCount]);

  const handleSwitchNicheInline = (marketId: string) => {
    if (!marketId || marketId === nicheInfo?.id || isPending) return;
    const targetMarket = allMarkets.find((m) => m.id === marketId);
    if (targetMarket) {
      setNicheInfo(targetMarket);
      if (targetMarket.keywords?.length) {
        setEditKeywords(targetMarket.keywords.join(", "));
      }
    }
    startTransition(async () => {
      await switchMarketAction(marketId);
      router.refresh();
    });
  };

  // Fallback load only if no initialRule was supplied by the server
  useEffect(() => {
    if (initialRule) return;
    getActiveRulesForDiscoveryAction().then((res) => {
      if (res.ok && res.rule) {
        setActiveRule(res.rule);
        if ((res as any).market) {
          setNicheInfo((res as any).market);
        }
        const savedStates = res.rule.geography?.states || ["TX"];
        const savedCities = res.rule.geography?.cities || [];
        setEditStates(savedStates.join(", "));
        setEditCities(savedCities.join(", "));
        if (res.rule.discovery?.keywords && res.rule.discovery.keywords.length > 0) {
          setEditKeywords(res.rule.discovery.keywords.join(", "));
        } else if ((res as any).market?.keywords?.length > 0) {
          setEditKeywords((res as any).market.keywords.join(", "));
        }
        setEditMinScore(res.rule.scoring?.minScore ?? 60);
        setEditMinEmployees(res.rule.size?.minEmployees ?? null);
        setEditMaxEmployees(res.rule.size?.maxEmployees ?? null);
        setEditMinDoors(res.rule.size?.minDoors ?? null);
        setGate(resolveGate((res.rule as any).gate));
      }
    });

    getLatestReviewLeadsAction().then((res) => {
      if (res.ok && res.leads) {
        setLeads(res.leads as any);
        setTotalReviewCount(res.totalCount || res.leads.length);
        setCrmReadyCount((res as any).crmReadyCount ?? res.leads.length);
        if ((res as any).gate) {
          setGate(resolveGate((res as any).gate));
        }
      }
    });
  }, [initialRule]);

  // Toggle a Must-Have Quality Gate field and immediately save + re-filter
  const handleToggleGateField = async (field: GateField) => {
    if (!canEditRules) return;
    const nextGate: LeadGate = { ...gate, [field]: !gate[field] };
    setGate(nextGate);

    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);

    const res = await updateRuleTargetingAction({
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: isHvacActive ? null : editMinDoors,
      targetTitles: titlesArr,
      serviceOfferings: selectedOfferings,
      gate: nextGate,
    });

    if (res.ok) {
      const refreshed = await getLatestReviewLeadsAction();
      if (refreshed.ok && refreshed.leads) {
        setLeads(refreshed.leads as any);
        setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
        setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
      }
    }
  };

  // Toggle an Optional / Preferred signal (NEVER rejects leads; boosts priority & score)
  const handleTogglePreferredField = async (field: GateField) => {
    if (!canEditRules) return;
    const nextPref: LeadGate = { ...preferredGate, [field]: !preferredGate[field] };
    setPreferredGate(nextPref);

    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);

    await updateRuleTargetingAction({
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: isHvacActive ? null : editMinDoors,
      targetTitles: titlesArr,
      serviceOfferings: selectedOfferings,
      gate,
      preferredGate: nextPref,
    });
  };

  const handleAddCustomPreferredRule = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = customPrefText.trim();
    if (!trimmed) return;
    const current = preferredGate.customMustHaves || [];
    if (current.some((x) => x.toLowerCase() === trimmed.toLowerCase())) {
      setCustomPrefText("");
      setShowCustomPrefInput(false);
      return;
    }
    const nextPref: LeadGate = { ...preferredGate, customMustHaves: [...current, trimmed] };
    setPreferredGate(nextPref);
    setCustomPrefText("");
    setShowCustomPrefInput(false);

    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);

    await updateRuleTargetingAction({
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: isHvacActive ? null : editMinDoors,
      targetTitles: titlesArr,
      serviceOfferings: selectedOfferings,
      gate,
      preferredGate: nextPref,
    });
  };

  const handleRemoveCustomPreferredRule = async (ruleText: string) => {
    const nextPref: LeadGate = {
      ...preferredGate,
      customMustHaves: (preferredGate.customMustHaves || []).filter((x) => x !== ruleText),
    };
    setPreferredGate(nextPref);

    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);

    await updateRuleTargetingAction({
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: isHvacActive ? null : editMinDoors,
      targetTitles: titlesArr,
      serviceOfferings: selectedOfferings,
      gate,
      preferredGate: nextPref,
    });
  };

  const handleApplyIntentPreset = async (preset: {
    id: string;
    label: string;
    keywords: string[];
    negativeKeywords: string[];
    businessType: "both" | "commercial" | "residential";
    subNiche: string;
    minEmployees: number | null;
    maxEmployees: number | null;
    minDoors: number | null;
    minScore: number;
    customMustHaves?: string[];
    gate?: Partial<LeadGate>;
  }) => {
    const kwStr = preset.keywords.join(", ");
    const negStr = preset.negativeKeywords.join(", ");
    const baselineGate: LeadGate = {
      requirePhone: !isProductMarketingActive,
      requireWebsite: true,
      requireLocation: !isProductMarketingActive,
      requireDecisionMaker: false,
      requireEmail: isProductMarketingActive,
      requireDirectPhone: false,
      requireBleedingAds: false,
      requireHighValueProperty: false,
      customMustHaves: preset.customMustHaves ?? [],
    };
    const nextGate: LeadGate = {
      ...baselineGate,
      ...(preset.gate || {}),
      customMustHaves: preset.customMustHaves ?? [],
    };

    // 1. Instantaneous UI state update (0ms lag, never blocks clicking another preset)
    setSelectedPresetId(preset.id);
    setEditKeywords(kwStr);
    setEditNegativeKeywords(negStr);
    setEditBusinessType(preset.businessType);
    setEditSubNiche(preset.subNiche);
    setEditMinEmployees(preset.minEmployees);
    setEditMaxEmployees(preset.maxEmployees);
    setEditMinDoors(preset.minDoors);
    setEditMinScore(preset.minScore);
    setGate(nextGate);
    setSuccessBanner(
      `Applied ICP Preset: "${preset.label}". Strict niche verification, negative exclusions, and quality gates are now active.`
    );

    if (!canEditRules) return;

    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const reqSeq = ++presetSaveSeqRef.current;

    // 2. Non-blocking background persistence with sequence guard against rapid clicking
    try {
      const res = await updateRuleTargetingAction({
        states: statesArr.length > 0 ? statesArr : ["TX"],
        cities: citiesArr,
        minScore: preset.minScore,
        keywords: preset.keywords,
        negativeKeywords: preset.negativeKeywords,
        subNiche: preset.subNiche,
        businessType: preset.businessType,
        minEmployees: preset.minEmployees,
        maxEmployees: preset.maxEmployees,
        minDoors: preset.minDoors,
        gate: nextGate,
      });

      if (reqSeq !== presetSaveSeqRef.current) return;

      if (res.ok && res.rule) {
        setActiveRule(res.rule);
        const refreshed = await getLatestReviewLeadsAction();
        if (reqSeq === presetSaveSeqRef.current && refreshed.ok && refreshed.leads) {
          setLeads(refreshed.leads as any);
          setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
          setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
        }
      }
    } catch {
      // Non-blocking
    }
  };

  const handleSelectSubNicheTab = (group: string, marketPresets: IntentPreset[]) => {
    setSelectedPresetGroup(group);
    if (group === "all") return;
    const matching = marketPresets.filter((p) => p.filterGroup === group);
    if (matching.length > 0) {
      const alreadyActiveInGroup = matching.some(
        (p) => p.id === selectedPresetId || (editSubNiche && p.subNiche === editSubNiche)
      );
      if (!alreadyActiveInGroup) {
        handleApplyIntentPreset(matching[0]!);
      }
    }
  };

  const handleAddCustomGateRule = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = customGateText.trim();
    if (!trimmed) return;
    const currentCustom = gate.customMustHaves || [];
    if (currentCustom.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
      setCustomGateText("");
      setShowCustomGateInput(false);
      return;
    }
    const nextCustom = [...currentCustom, trimmed];
    const nextGate: LeadGate = { ...gate, customMustHaves: nextCustom };
    setGate(nextGate);
    setCustomGateText("");
    setShowCustomGateInput(false);

    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    if (!kwsArr.some((k) => k.toLowerCase() === trimmed.toLowerCase())) {
      kwsArr.push(trimmed);
      setEditKeywords(kwsArr.join(", "));
    }

    await updateRuleTargetingAction({
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: editMinDoors,
      gate: nextGate,
    });
    const refreshed = await getLatestReviewLeadsAction();
    if (refreshed.ok && refreshed.leads) {
      setLeads(refreshed.leads as any);
      setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
      setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
    }
  };

  const handleRemoveCustomGateRule = async (ruleText: string) => {
    const nextCustom = (gate.customMustHaves || []).filter((item) => item !== ruleText);
    const nextGate: LeadGate = { ...gate, customMustHaves: nextCustom };
    setGate(nextGate);

    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);

    await updateRuleTargetingAction({
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: editMinDoors,
      gate: nextGate,
    });
    const refreshed = await getLatestReviewLeadsAction();
    if (refreshed.ok && refreshed.leads) {
      setLeads(refreshed.leads as any);
      setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
      setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
    }
  };

  const handlePresetCount = (count: number) => {
    setTargetCount(count);
    setCustomCountInput(String(count));
  };

  const handleCustomCountChange = (val: string) => {
    setCustomCountInput(val);
    const parsed = parseInt(val, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      setTargetCount(Math.min(Math.max(parsed, 1), 200));
    }
  };

  // Primary 1-Click Discovery Action with Live Console Streaming
  const handleStartDiscovery = () => {
    setErrorMsg(null);
    setSuccessBanner(null);
    setRunSummary(null);

    const finalCount = Math.min(Math.max(parseInt(customCountInput, 10) || targetCount || 25, 1), 200);
    setTargetCount(finalCount);
    setCustomCountInput(String(finalCount));

    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);

    // Initialize Live Discovery Console state
    setIsRunningDiscovery(true);
    setShowTerminal(true);
    setElapsedSeconds(0);
    setLiveCounters({
      scanned: 0,
      inspected: 0,
      rejected: 0,
      approved: 0,
      target: finalCount,
    });

    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);

    const nowTime = new Date().toTimeString().split(" ")[0] || "00:00:00";
    setTerminalLogs([
      {
        id: `init_${Date.now()}`,
        runId: "",
        seq: 0,
        timestamp: nowTime,
        isoTime: new Date().toISOString(),
        level: "info",
        stage: "INIT",
        message: `Launching live lead discovery for ${nicheInfo?.name || "Active Niche"} (Target: ${finalCount} leads)...`,
      },
    ]);

    // Timer interval
    timerIntervalRef.current = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    // For Product Marketing, if user entered a custom Sub-Vertical / ICP and left the default seed keywords
    // untouched, derive keywords directly from their custom ICP so old defaults never contaminate search results.
    const defaultPmSeedSet = new Set([
      "used car dealership",
      "auto dealer",
      "ecommerce brand",
      "b2b saas company",
      "digital agency",
    ]);
    const isUsingUneditedPmDefaults =
      isProductMarketingActive &&
      kwsArr.length > 0 &&
      kwsArr.every((k) => defaultPmSeedSet.has(k.toLowerCase()));
    const customSubParts =
      editSubNiche &&
      editSubNiche.toLowerCase() !== "product_marketing" &&
      !editSubNiche.startsWith("pm_")
        ? editSubNiche
            .split(/[,;&|/]+/)
            .map((s) => s.trim())
            .filter((s) => s.length >= 3)
        : [];
    const effectiveKeywordsForRun =
      isProductMarketingActive && customSubParts.length > 0 && (kwsArr.length === 0 || isUsingUneditedPmDefaults)
        ? customSubParts
        : kwsArr;

    // Launch non-blocking discovery action
    startLeadDiscoveryAction({
      targetCount: finalCount,
      keywords: effectiveKeywordsForRun,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: isProductMarketingActive ? "both" : editBusinessType,
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      gate,
      preferredGate,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: isHvacActive || isProductMarketingActive ? null : editMinDoors,
      targetTitles: titlesArr,
      serviceOfferings: selectedOfferings,
    })
      .then((startRes) => {
        if (!startRes.ok || !startRes.runId) {
          setIsRunningDiscovery(false);
          if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
          setErrorMsg(startRes.error || "Failed to start discovery run.");
          return;
        }

        const runId = startRes.runId;
        setActiveRunId(runId);

        let lastSeenIso = "";
        let isPolling = false;
        const pollStatus = async () => {
          if (isPolling) return;
          isPolling = true;
          try {
            let data: any = null;
            try {
              const res = await fetch(
                `/api/discover/status?runId=${runId}${lastSeenIso ? `&since=${encodeURIComponent(lastSeenIso)}` : ""}`,
                { cache: "no-store" }
              );
              if (res.ok) {
                data = await res.json();
              }
            } catch {
              // fallback
            }

            if (!data || !data.ok) {
              data = await getDiscoveryProgressAction(runId, lastSeenIso);
            }

            if (data && data.ok) {
              if (data.logs && data.logs.length > 0) {
                setTerminalLogs((prev) => {
                  const existingIds = new Set(prev.map((l) => l.id));
                  const newItems = data.logs.filter((l: any) => !existingIds.has(l.id));
                  return [...prev, ...newItems];
                });
                lastSeenIso = data.logs[data.logs.length - 1].isoTime;
              }

              const scanned = data.counters?.totalCandidates || 0;
              const inspected = data.counters?.completedJobs || 0;
              const approved = data.counters?.approvedCount || 0;
              const rejected = Math.max(0, scanned - approved);

              setLiveCounters({
                scanned,
                inspected,
                rejected,
                approved,
                target: finalCount,
              });

              if (data.isFinished) {
                if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
                if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
                setIsRunningDiscovery(false);

                if (data.status === "FAILED" || data.lastError) {
                  setErrorMsg(data.lastError || "Discovery stopped: Search provider limit reached or run failed.");
                }

                if (data.leads && data.leads.length > 0) {
                  setLeads(data.leads);
                } else {
                  getLatestReviewLeadsAction().then((latest) => {
                    if (latest.ok && latest.leads) {
                      setLeads(latest.leads as any);
                      if (typeof latest.totalCount === "number") setTotalReviewCount(latest.totalCount);
                      if (typeof latest.crmReadyCount === "number") setCrmReadyCount(latest.crmReadyCount);
                    }
                  });
                }

                const totalRev = data.totalReviewCount ?? (data.leads ? data.leads.length : 0);
                const crmR = data.crmReadyCount ?? totalRev;
                setTotalReviewCount(totalRev);
                setCrmReadyCount(crmR);

                setRunSummary({
                  totalScanned: scanned,
                  qualifiedCount: approved,
                  rejectedCount: rejected,
                  crmReadyCount: crmR,
                });

                if (approved > 0) {
                  setSuccessBanner(
                    `Discovery complete for ${nicheInfo?.name || "Active Niche"}: ${approved} qualified leads verified and staged for review!`
                  );
                } else if (!data.lastError && data.status !== "FAILED") {
                  setSuccessBanner(
                    `Discovery completed. Scanned ${scanned} web candidates. Anti-dump filters rejected off-niche results to keep your CRM clean.`
                  );
                }
              }
            }
          } catch (pollErr) {
            console.warn("Polling discovery status error:", pollErr);
          } finally {
            isPolling = false;
          }
        };

        // Poll immediately and then every 1200ms
        pollStatus();
        pollIntervalRef.current = setInterval(pollStatus, 1200);
      })
      .catch((err) => {
        setIsRunningDiscovery(false);
        if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
        setErrorMsg(err?.message || "Failed to initiate discovery.");
      });
  };

  const handleAutoDistributeFromDiscover = async () => {
    if (!nicheInfo?.id) return;
    setDistributing(true);
    const res = await autoDistributeLeadsAction({ marketId: nicheInfo.id });
    setDistributing(false);
    if (res.ok) {
      setSuccessBanner(
        res.distributedCount && res.distributedCount > 0
          ? `Assigned ${res.distributedCount} unassigned leads equally across your callers. Ready to dial in Leads CRM!`
          : "All qualified leads in this niche are already assigned to callers."
      );
    } else {
      setErrorMsg(res.error || "Failed to distribute leads");
    }
  };

  // Quick Approve Lead from this page: moves lead directly into Leads CRM and removes from staging
  const handleQuickApprove = async (id: string) => {
    setActionLoadingId(id);
    const caller = allMembers.find((m) => m.id === selectedCallerId);
    const targetLead = leads.find((l) => l.id === id);
    const res = await quickApproveLeadAction(id, {
      memberId: caller ? caller.id : null,
      memberName: caller ? caller.name : null,
    });
    setActionLoadingId(null);
    if (res.ok) {
      setLeads((prev) => prev.filter((l) => l.id !== id));
      setTotalReviewCount((prev) => Math.max(0, prev - 1));
      setCrmReadyCount((prev) => prev + 1);
      setSuccessBanner(
        caller
          ? `Moved "${targetLead?.name || "Lead"}" to Leads CRM (Assigned to ${caller.name})! Ready to dial.`
          : `Moved "${targetLead?.name || "Lead"}" to Leads CRM! Ready to dial.`
      );
    } else {
      setErrorMsg(res.error || "Failed to approve lead");
    }
  };

  const toggleSelectLead = (id: string) => {
    setSelectedLeadIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedLeadIds.size === leads.length) {
      setSelectedLeadIds(new Set());
    } else {
      setSelectedLeadIds(new Set(leads.map((l) => l.id)));
    }
  };

  const handleSelectCount = (count: number) => {
    const slice = leads.slice(0, count).map((l) => l.id);
    setSelectedLeadIds(new Set(slice));
  };

  const handleClearSelection = () => {
    setSelectedLeadIds(new Set());
  };

  // Bulk Approve Selected (or All) Pending Leads into CRM: moves staged leads to CRM queue
  const handleBulkApprove = async () => {
    setBulkApproving(true);
    setErrorMsg(null);
    try {
      const caller = allMembers.find((m) => m.id === selectedCallerId);
      const isSelectedOnly = selectedLeadIds.size > 0;
      const targetIds = isSelectedOnly ? Array.from(selectedLeadIds) : undefined;
      const res = await approveAllReviewLeadsAction({
        leadIds: targetIds,
        assignToMemberId: caller ? caller.id : null,
        assignToMemberName: caller ? caller.name : null,
      });
      if (res.ok) {
        const count = res.approvedCount || 0;
        setSelectedLeadIds(new Set());
        const latest = await getLatestReviewLeadsAction();
        if (latest.ok) {
          setLeads(latest.leads as LeadItem[]);
          setTotalReviewCount(latest.totalCount ?? 0);
          setCrmReadyCount(latest.crmReadyCount ?? 0);
        } else if (res.approvedIds && res.approvedIds.length > 0) {
          const approvedSet = new Set(res.approvedIds);
          setLeads((prev) => prev.filter((l) => !approvedSet.has(l.id)));
          setTotalReviewCount((prev) => Math.max(0, prev - count));
          setCrmReadyCount((prev) => prev + count);
        }
        setSuccessBanner(
          caller
            ? `Moved ${count} leads to Leads CRM assigned to ${caller.name}! Ready for outreach.`
            : `Moved ${count} leads to Leads CRM queue! Ready for outreach.`
        );
        router.refresh();
      } else {
        setErrorMsg(res.error || "Failed to approve leads");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to approve leads. Please check connection and retry.");
    } finally {
      setBulkApproving(false);
    }
  };

  // Quick Reject / Discard Lead from this page
  const handleQuickReject = async (id: string) => {
    setActionLoadingId(id);
    const targetLead = leads.find((l) => l.id === id);
    const res = await quickRejectLeadAction(id);
    setActionLoadingId(null);
    if (res.ok) {
      setLeads((prev) => prev.filter((l) => l.id !== id));
      setTotalReviewCount((prev) => Math.max(0, prev - 1));
      setSuccessBanner(`Discarded "${targetLead?.name || "Lead"}" from staging.`);
    } else {
      setErrorMsg(res.error || "Failed to discard lead");
    }
  };

  // Save Quick Target Filters
  const handleSaveFilters = async () => {
    setSavingFilters(true);
    const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
    const kwsArr = editKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
    const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);

    const res = await updateRuleTargetingAction({
      states: statesArr.length > 0 ? statesArr : ["TX"],
      cities: citiesArr,
      minScore: editMinScore,
      keywords: kwsArr,
      negativeKeywords: negsArr,
      subNiche: editSubNiche,
      businessType: editBusinessType,
      gate,
      preferredGate,
      minEmployees: editMinEmployees,
      maxEmployees: editMaxEmployees,
      minDoors: isHvacActive ? null : editMinDoors,
      targetTitles: titlesArr,
      serviceOfferings: selectedOfferings,
    });
    setSavingFilters(false);

    if (res.ok && res.rule) {
      setActiveRule(res.rule);
      setIsEditingFilters(false);
      const refreshed = await getLatestReviewLeadsAction();
      if (refreshed.ok && refreshed.leads) {
        setLeads(refreshed.leads as any);
        setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
        setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
      }
      setSuccessBanner(
        `Targeting & Quality Gate updated for ${nicheInfo?.name || "Active Niche"}. ${
          res.reScore ? `Re-evaluated ${res.reScore.reScoredCount} leads against your rules.` : ""
        }`
      );
    } else {
      setErrorMsg(res.error || "Failed to update targeting rules");
    }
  };

  const copyPhone = (phone: string, id: string) => {
    navigator.clipboard.writeText(phone);
    setCopiedPhoneId(id);
    setTimeout(() => setCopiedPhoneId(null), 2000);
  };

  const handleParseIcpBrief = async () => {
    const clean = icpBriefInput.trim();
    if (!clean) return;
    setParsingBrief(true);
    setErrorMsg(null);
    const res = await parseIcpBriefAction(clean);
    setParsingBrief(false);
    if (!res.ok || !res.parsed) {
      setErrorMsg(res.error || "Could not parse ICP brief.");
      return;
    }
    const p = res.parsed;
    setEditKeywords(p.keywords.join(", "));
    setEditNegativeKeywords(p.negativeKeywords.join(", "));
    setEditStates(p.states.join(", "));
    setEditCities(p.cities.join(", "));
    setEditSubNiche(p.subNiche);
    setIsCustomSubNicheMode(Boolean(p.subNiche));
    setEditBusinessType(p.businessType);
    setEditMinEmployees(p.minEmployees);
    setEditMaxEmployees(p.maxEmployees);
    if (!isHvacActive && !isProductMarketingActive) {
      setEditMinDoors(p.minDoors);
    }
    setEditTargetTitles(p.targetTitles.join(", "));
    setEditMinScore(p.minScore);
    const nextGate: LeadGate = {
      ...gate,
      ...p.gate,
      customMustHaves: p.customMustHaves || [],
    };
    const nextPref: LeadGate = {
      ...preferredGate,
      ...p.preferredGate,
      customMustHaves: Array.from(
        new Set([...(preferredGate.customMustHaves || []), ...(p.preferredCustom || [])])
      ),
    };
    setGate(nextGate);
    setPreferredGate(nextPref);
    setShowBriefParser(false);

    if (canEditRules) {
      const saveRes = await updateRuleTargetingAction({
        states: p.states,
        cities: p.cities,
        minScore: p.minScore,
        keywords: p.keywords,
        negativeKeywords: p.negativeKeywords,
        subNiche: p.subNiche,
        businessType: p.businessType,
        minEmployees: p.minEmployees,
        maxEmployees: p.maxEmployees,
        minDoors: isHvacActive || isProductMarketingActive ? null : p.minDoors,
        targetTitles: p.targetTitles,
        gate: nextGate,
        preferredGate: nextPref,
      });
      if (saveRes.ok && saveRes.rule) {
        setActiveRule(saveRes.rule);
        const refreshed = await getLatestReviewLeadsAction();
        if (refreshed.ok && refreshed.leads) {
          setLeads(refreshed.leads as any);
          setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
          setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
        }
      }
    }
    setSuccessBanner(
      `${p.summary} Keywords, team size, exclusions, and quality gates applied automatically (${p.parserSource === "gemini" ? "AI Parser" : "Smart Parser"}).`
    );
  };

  const updateAutopilotTarget = (
    memberId: string,
    patch: Partial<CallerAutopilotTarget>
  ) => {
    setAutopilotDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        targets: prev.targets.map((t) =>
          t.memberId === memberId ? { ...t, ...patch } : t
        ),
      };
    });
  };

  const handleSaveAutopilotConfig = async (overrideCfg?: LeadAutopilotConfig) => {
    const payload = overrideCfg || autopilotDraft;
    if (!payload) return;
    setSavingAutopilot(true);
    setAutopilotSavedFeedback(false);
    setErrorMsg(null);
    const res = await saveAutopilotConfigAction(payload);
    setSavingAutopilot(false);
    if (res.ok && res.snapshot) {
      setAutopilotSnap(res.snapshot);
      const tMap = new Map(res.snapshot.config.targets.map((t) => [t.memberId, t]));
      setAutopilotDraft({
        masterEnabled: res.snapshot.config.masterEnabled,
        targets: res.snapshot.callers.map(
          (c) =>
            tMap.get(c.memberId) || {
              memberId: c.memberId,
              memberName: c.memberName,
              enabled: false,
              marketId: c.allowedNicheIds?.[0] || activeMarket?.id || "",
              triggerBelowFresh: 0,
              targetBatchCount: 100,
              minIcpScore: 75,
              autoApproveToCrm: true,
              cooldownMinutes: 20,
              preShiftHourPkt: null,
              lastStatus: "IDLE",
            }
        ),
      });
      setAutopilotSavedFeedback(true);
      setTimeout(() => setAutopilotSavedFeedback(false), 3500);
      setSuccessBanner(
        res.snapshot.config.masterEnabled
          ? "Auto-Pilot ON & Saved! Enabled callers are monitored 24/7 (including offline & pre-shift) with your active ICP filters."
          : "Auto-Pilot rules saved (Master Switch is OFF)."
      );
    } else {
      setErrorMsg(res.error || "Failed to save Auto-Pilot settings.");
    }
  };

  const attachLiveRunPolling = (runId: string, batchTarget: number, label: string, refreshAutopilot = false) => {
    setActiveRunId(runId);
    setIsRunningDiscovery(true);
    setShowTerminal(true);
    setElapsedSeconds(0);
    setLiveCounters({
      scanned: 0,
      inspected: 0,
      rejected: 0,
      approved: 0,
      target: batchTarget,
    });
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);

    const nowTime = new Date().toTimeString().split(" ")[0] || "00:00:00";
    setTerminalLogs([
      {
        id: `init_${Date.now()}`,
        runId,
        seq: 0,
        timestamp: nowTime,
        isoTime: new Date().toISOString(),
        level: "info",
        stage: "INIT",
        message: `${label} launched (Target: ${batchTarget} verified leads)...`,
      },
    ]);
    timerIntervalRef.current = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    let lastSeenIso = "";
    let isPolling = false;
    let apTickCounter = 0;
    const poll = async () => {
      if (isPolling) return;
      isPolling = true;
      try {
        let data: any = null;
        try {
          const r = await fetch(
            `/api/discover/status?runId=${runId}${lastSeenIso ? `&since=${encodeURIComponent(lastSeenIso)}` : ""}`,
            { cache: "no-store" }
          );
          if (r.ok) data = await r.json();
        } catch {}
        if (!data || !data.ok) {
          data = await getDiscoveryProgressAction(runId, lastSeenIso);
        }
        if (data && data.ok) {
          if (data.logs && data.logs.length > 0) {
            setTerminalLogs((prev) => {
              const existingIds = new Set(prev.map((l) => l.id));
              const newItems = data.logs.filter((l: any) => !existingIds.has(l.id));
              return [...prev, ...newItems];
            });
            lastSeenIso = data.logs[data.logs.length - 1].isoTime;
          }
          const scanned = data.counters?.totalCandidates || 0;
          const inspected = data.counters?.completedJobs || 0;
          const approved = data.counters?.approvedCount || 0;
          setLiveCounters({
            scanned,
            inspected,
            rejected: Math.max(0, scanned - approved),
            approved,
            target: batchTarget,
          });
          apTickCounter++;
          if (refreshAutopilot && apTickCounter % 2 === 0) {
            getAutopilotDashboardAction().then((ap) => {
              if (ap.ok && ap.snapshot) setAutopilotSnap(ap.snapshot);
            }).catch(() => {});
          }
          if (data.isFinished) {
            if (pollIntervalRef.current) clearInterval(pollIntervalRef.current);
            if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
            setIsRunningDiscovery(false);
            setRunningAutopilotKey(null);
            if (refreshAutopilot) {
              getAutopilotDashboardAction().then((ap) => {
                if (ap.ok && ap.snapshot) setAutopilotSnap(ap.snapshot);
              }).catch(() => {});
            }
            if (data.status === "FAILED" || data.lastError) {
              setErrorMsg(data.lastError || "Discovery stopped: Search provider limit reached or run failed.");
            } else {
              setSuccessBanner(
                `${label} finished: ${approved} verified leads qualified and pushed straight to the CRM queue!`
              );
            }
          }
        }
      } catch {} finally {
        isPolling = false;
      }
    };
    void poll();
    pollIntervalRef.current = setInterval(poll, 1500);
  };

  const anyAutopilotRunning = Boolean(
    autopilotSnap?.config?.targets?.some((t) => t.lastStatus === "RUNNING") ||
      (autopilotSnap?.activeRunningMarketIds?.length ?? 0) > 0
  );
  const autoAttachedRunRef = useRef<string | null>(null);

  useEffect(() => {
    const activeTarget = autopilotSnap?.config?.targets?.find(
      (t) => t.lastStatus === "RUNNING" && Boolean(t.lastRunId)
    );
    if (
      activeTarget?.lastRunId &&
      !isRunningDiscovery &&
      autoAttachedRunRef.current !== activeTarget.lastRunId
    ) {
      autoAttachedRunRef.current = activeTarget.lastRunId;
      attachLiveRunPolling(
        activeTarget.lastRunId,
        activeTarget.targetBatchCount || 100,
        `Auto-Pilot (${activeTarget.memberName || "Caller"})`,
        true
      );
    }
  }, [autopilotSnap, isRunningDiscovery]);

  useEffect(() => {
    if (!autopilotSnap?.config?.masterEnabled && !anyAutopilotRunning) return;
    const intervalMs = anyAutopilotRunning ? 8_000 : 25_000;
    const id = setInterval(async () => {
      try {
        const res = await getAutopilotDashboardAction();
        if (res.ok && res.snapshot) {
          setAutopilotSnap(res.snapshot);
        }
      } catch {}
    }, intervalMs);
    return () => clearInterval(id);
  }, [autopilotSnap?.config?.masterEnabled, anyAutopilotRunning]);

  const handleTriggerAutopilotNow = async (memberId: string) => {
    setRunningAutopilotKey(memberId);
    setErrorMsg(null);
    if (autopilotDraft) {
      const updatedTargets = autopilotDraft.targets.map((t) =>
        t.memberId === memberId ? { ...t, enabled: true } : t
      );
      const nextDraft: LeadAutopilotConfig = {
        masterEnabled: true,
        targets: updatedTargets,
      };
      setAutopilotDraft(nextDraft);
      await saveAutopilotConfigAction(nextDraft);
    }
    const res = await triggerAutopilotNowAction(memberId);
    if (res.ok) {
      if ((res as any).snapshot) {
        setAutopilotSnap((res as any).snapshot);
      }
      const firstResult = (res as any).results?.[0];
      if (firstResult?.runId) {
        const t = autopilotDraft?.targets.find((x) => x.memberId === memberId);
        attachLiveRunPolling(
          firstResult.runId,
          t?.targetBatchCount || 100,
          `Auto-Pilot (${firstResult.memberName || "Caller"})`,
          true
        );
      } else {
        setRunningAutopilotKey(null);
      }
      setSuccessBanner(
        firstResult?.message ||
          "Auto-Pilot refill launched! Qualified leads are now streaming straight into the caller's CRM queue."
      );
    } else {
      setRunningAutopilotKey(null);
      setErrorMsg(res.error || "Failed to trigger Auto-Pilot refill.");
    }
  };

  const states: string[] = editStates
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const cities: string[] = editCities
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  const minScore = editMinScore ?? activeRule?.scoring?.minScore ?? 60;
  const activeNicheName = nicheInfo?.name || "Target Niche";
  const locationSummary =
    cities.length > 0
      ? `${(states.length ? states : ["TX"]).join(", ")} • ${cities.slice(0, 3).join(", ")}${cities.length > 3 ? ` +${cities.length - 3}` : ""}`
      : `${(states.length ? states : ["TX"]).join(", ")} (All Major Metro Areas)`;

  return (
    <div className="space-y-6">
      {/* Evidence Drawer Modal */}
      {evidenceCompanyId && (
        <EvidenceDrawer
          companyId={evidenceCompanyId}
          onClose={() => setEvidenceCompanyId(null)}
        />
      )}

      {/* Main Command Center Card */}
      <div className="rounded-2xl border border-zinc-800/80 bg-[#121215] p-6 md:p-8 shadow-2xl space-y-6 text-zinc-100">
        {/* Top Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-zinc-800/80 pb-5">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-zinc-800 text-zinc-200 border border-zinc-700">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                Live Web Discovery &bull; AI Verification Engine
              </span>
              {switchableMarkets.length > 1 && (
                <div className="inline-flex flex-wrap items-center gap-1 p-0.5 rounded-full bg-[#07080b] border border-white/[0.12] text-xs shadow-sm">
                  {switchableMarkets.map((m) => {
                    const isSelected = m.id === nicheInfo?.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={isPending || isRunningDiscovery}
                        onClick={() => handleSwitchNicheInline(m.id)}
                        className={`px-3 py-1 rounded-full text-[11px] font-bold transition cursor-pointer flex items-center gap-1.5 ${
                          isSelected
                            ? m.key === "product_marketing"
                              ? "bg-violet-500 text-white shadow-sm"
                              : "bg-white text-black shadow-sm"
                            : "text-zinc-400 hover:text-white"
                        }`}
                      >
                        <span>{formatMarketPillLabel(m)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <h1 className="text-xl md:text-2xl font-bold text-white tracking-tight">
              Find &amp; Qualify {activeNicheName} Leads
            </h1>
            <p className="text-xs text-zinc-400 max-w-2xl leading-relaxed">
              Discovers real {activeNicheName} companies, crawls their live websites to extract verified phone numbers, decision makers, and emails, and strictly blocks any incomplete lead from entering your CRM.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start md:self-auto">
            <button
              type="button"
              onClick={() => setShowTerminal((prev) => !prev)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-semibold transition shadow-sm ${
                showTerminal || isRunningDiscovery
                  ? "bg-zinc-800 text-emerald-400 border-zinc-700 font-bold"
                  : "bg-zinc-900 hover:bg-zinc-800 border-zinc-800 text-zinc-300 hover:text-white"
              }`}
            >
              <Terminal className="w-3.5 h-3.5" />
              <span>{showTerminal ? "Hide Live Console" : "Live Crawl Console"}</span>
              {isRunningDiscovery ? (
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping inline-block" />
              ) : (
                terminalLogs.length > 0 && (
                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-zinc-800 text-zinc-400">
                    {terminalLogs.length}
                  </span>
                )
              )}
            </button>
            <Link
              href="/caller"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-zinc-200 text-black text-xs font-bold transition shadow-sm"
            >
              <span>Open Leads CRM</span>
              <span className="px-1.5 py-0.5 rounded-full bg-zinc-900 text-white font-bold text-[10px]">
                {crmReadyCount}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {/* Unified Custom High-Ticket ICP, Focus & Scale Studio (Single Source of Truth) */}
        <div className="p-5 rounded-2xl bg-gradient-to-b from-[#0d0e12] via-[#090a0d] to-[#060608] border border-white/[0.08] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12)] space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
            <div>
              <div className="text-xs font-bold text-zinc-100 flex items-center gap-2 tracking-wide uppercase">
                <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-300" />
                <span>Custom High-Ticket ICP, Focus &amp; Direct Owner Targeting ({activeNicheName})</span>
              </div>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Single unified configuration directly powering live web discovery, AI extraction, and CRM qualification gates.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {canEditRules && (
                <button
                  type="button"
                  onClick={() => setShowBriefParser((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                    showBriefParser
                      ? "border-violet-400/50 bg-violet-500/20 text-violet-200"
                      : "border-violet-500/30 bg-violet-950/20 text-violet-300 hover:bg-violet-950/40"
                  }`}
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{showBriefParser ? "Hide ICP Prompt Box" : "Paste Full ICP Brief"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowTavilyDrawer(!showTavilyDrawer)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                  tavilyStatus?.isConfigured
                    ? "border-emerald-500/30 bg-emerald-950/20 text-emerald-300 hover:bg-emerald-950/40"
                    : "border-amber-500/30 bg-amber-950/20 text-amber-300 hover:bg-amber-950/40"
                }`}
                title="View Tavily Search API key status, credits, and live query configuration"
              >
                <Key className="w-3 h-3" />
                <span>
                  {tavilyStatus?.isConfigured ? `Tavily: ${tavilyStatus.maskedKey}` : "Set Tavily Key"}
                </span>
              </button>

              {canEditRules && (
                <button
                  type="button"
                  disabled={optimizingStorage}
                  onClick={handleOptimizeStorage}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/[0.1] bg-white/[0.03] hover:bg-white/[0.07] text-[11px] font-semibold text-zinc-300 transition cursor-pointer disabled:opacity-50"
                  title="Purge heavy crawled HTML and contact payload records from disqualified/rejected leads to save Supabase DB storage, while retaining domain blocklist tombstones so junk sites are never re-crawled."
                >
                  {optimizingStorage ? (
                    <Loader2 className="w-3 h-3 animate-spin text-zinc-300" />
                  ) : (
                    <Database className="w-3 h-3 text-zinc-400" />
                  )}
                  <span>{optimizingStorage ? "Optimizing Storage..." : "Optimize Supabase Storage"}</span>
                </button>
              )}
              {canEditRules && (
                <button
                  type="button"
                  disabled={savingFilters}
                  onClick={handleSaveFilters}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-b from-white to-zinc-200 text-black font-bold text-[11px] shadow-sm hover:from-zinc-100 hover:to-zinc-300 transition cursor-pointer"
                >
                  {savingFilters ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                  <span>Save &amp; Apply ICP Rules</span>
                </button>
              )}
            </div>
          </div>

          {/* Storage Optimization Feedback Banner */}
          {storageFeedback && (
            <div
              className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 text-xs ${
                storageFeedback.ok
                  ? "bg-emerald-950/30 border-emerald-500/40 text-emerald-200"
                  : "bg-rose-950/30 border-rose-500/40 text-rose-200"
              }`}
            >
              <div className="flex items-start sm:items-center gap-2.5">
                {storageFeedback.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
                )}
                <div>
                  <div className="font-semibold flex items-center gap-2">
                    <span>
                      {storageFeedback.ok ? "Supabase Storage Optimized Successfully" : "Storage Optimization Failed"}
                    </span>
                    {storageFeedback.ok && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                        0 active/saved leads touched • 100% Safe
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] opacity-80 mt-0.5">{storageFeedback.message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStorageFeedback(null)}
                className="p-1 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Tavily API Key & Telemetry Drawer */}
          {showTavilyDrawer && (
            <div className="p-4 rounded-xl bg-[#030305] border border-white/[0.1] space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Key className="w-3.5 h-3.5 text-zinc-300" />
                  <span className="font-semibold text-zinc-200">Tavily Search API Key &amp; Account Health</span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full font-mono border ${
                      tavilyStatus?.isConfigured
                        ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/30"
                        : "bg-amber-500/20 text-amber-300 border-amber-500/30"
                    }`}
                  >
                    {tavilyStatus?.isConfigured ? "Connected" : "No Key Set"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTavilyDrawer(false)}
                  className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-[11px] text-zinc-400">
                Tavily powers live autonomous web discovery across targeted cities and states. You can update or replace your API key at any time without needing to redeploy on Vercel.
              </p>
              <form onSubmit={handleSaveApiKey} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
                <input
                  type="text"
                  placeholder={
                    tavilyStatus?.isConfigured
                      ? `Current key: ${tavilyStatus.maskedKey} (paste new key to replace)`
                      : "tvly-..."
                  }
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  className="flex-1 bg-black border border-white/[0.15] rounded-xl px-3.5 py-2 text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-300"
                />
                <button
                  type="submit"
                  disabled={isSavingKey || !apiKeyInput.trim()}
                  className="px-4 py-2 rounded-xl bg-gradient-to-b from-white to-zinc-200 text-black font-bold text-xs shadow transition hover:from-zinc-100 hover:to-zinc-300 disabled:opacity-40 cursor-pointer"
                >
                  {isSavingKey ? "Saving..." : "Save & Activate Key"}
                </button>
                <a
                  href="https://app.tavily.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-2 text-center text-xs text-zinc-400 hover:text-zinc-100 underline shrink-0"
                >
                  Check Credits on Tavily →
                </a>
              </form>
            </div>
          )}

          {/* Dynamic Free-Text ICP Prompt Box (Zero Hardcoding) */}
          {showBriefParser && (
            <div className="p-4 rounded-xl bg-[#040509] border border-violet-500/30 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-violet-200 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-violet-400" />
                    <span>Dynamic ICP Prompt Auto-Config (Zero Hardcoding)</span>
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-0.5">
                    Paste any ICP description in plain English/Roman Urdu (industry, states, team size, listings/volume, ads, exclusions) — the engine configures every filter dynamically.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBriefParser(false)}
                  className="text-zinc-500 hover:text-white p-1"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <textarea
                rows={5}
                value={icpBriefInput}
                onChange={(e) => setIcpBriefInput(e.target.value)}
                placeholder="Paste any ICP spec here (e.g. US Residential Real Estate Brokerages, Texas, 5+ team members, 10+ active listings, Google/Meta Ads preferred, exclude solo agents...)"
                className="w-full rounded-xl bg-black/80 border border-white/[0.12] px-3.5 py-2.5 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-violet-400 leading-relaxed"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={parsingBrief || !icpBriefInput.trim()}
                  onClick={handleParseIcpBrief}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-500 hover:bg-violet-400 text-white font-bold text-xs transition disabled:opacity-40 cursor-pointer"
                >
                  {parsingBrief ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Parsing ICP Rules...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Auto-Configure ICP &amp; Apply</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Row 1: Sub-Vertical Mode + Business Polarity + Target Geography */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <div className="md:col-span-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-zinc-300 font-semibold block">
                  Sub-Vertical / Campaign Intent
                </label>
                <button
                  type="button"
                  onClick={() => setIsCustomSubNicheMode(!isCustomSubNicheMode)}
                  className="text-[10px] text-zinc-400 hover:text-zinc-100 font-mono transition cursor-pointer"
                >
                  {isCustomSubNicheMode ? "← Pick Built-In" : "+ Type Custom"}
                </button>
              </div>

              {isCustomSubNicheMode ? (
                <div className="space-y-1">
                  <input
                    type="text"
                    value={editSubNiche}
                    onChange={(e) => setEditSubNiche(e.target.value)}
                    placeholder="e.g. Digital Marketing Agency, Commercial Roofing..."
                    className="w-full bg-[#050507] border border-zinc-400 rounded-xl px-3.5 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-white font-medium"
                  />
                  <div className="flex items-center justify-between text-[10px] text-zinc-500 px-1">
                    <span className="text-zinc-400">Custom niche active (strict filter applied)</span>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCustomSubNicheMode(false);
                        setEditSubNiche("");
                      }}
                      className="text-zinc-400 hover:text-zinc-200 underline cursor-pointer"
                    >
                      Reset to All Operators
                    </button>
                  </div>
                </div>
              ) : (
                <select
                  value={editSubNiche}
                  onChange={(e) => {
                    if (e.target.value === "__custom__") {
                      setIsCustomSubNicheMode(true);
                      setEditSubNiche("");
                    } else {
                      setEditSubNiche(e.target.value);
                    }
                  }}
                  className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3.5 py-2.5 text-zinc-100 focus:outline-none focus:border-zinc-400"
                >
                  <option value="">All Verified {activeNicheName} Operators</option>
                  {isProductMarketingActive ? (
                    <>
                      <option value="Digital Marketing Agency, Social Media Marketing">
                        Digital Marketing &amp; Social Media Agencies
                      </option>
                      <option value="Content Creation Agency, YouTube Production Studio">
                        Content Creation &amp; YouTube Channels / Studios
                      </option>
                      <option value="Used Car Dealership, Independent Auto Dealer">
                        FBSniper — Used Car Dealers &amp; Marketplace Resellers
                      </option>
                      <option value="B2B SaaS Company, AI Automation Agency">
                        Astraventa Voice — B2B SaaS &amp; AI Agencies
                      </option>
                      <option value="E-Commerce Brand, Online Retail Store">
                        E-Commerce &amp; DTC Online Brands
                      </option>
                    </>
                  ) : isHvacActive ? (
                    <>
                      <option value="hvac_replacement">
                        Residential AC &amp; Heating Replacement Contractors
                      </option>
                      <option value="hvac_emergency">
                        24/7 Emergency HVAC Dispatch &amp; Repair
                      </option>
                      <option value="commercial_hvac">
                        Commercial HVAC &amp; Mechanical / RTU Contractors
                      </option>
                    </>
                  ) : (
                    <>
                      <option value="property_management">
                        Full-Service Property Management (Long-Term &amp; Multifamily)
                      </option>
                      <option value="airbnb_str">
                        STR &amp; Vacation Rental Managers (24/7 AI Concierge)
                      </option>
                      <option value="residential_real_estate">
                        Residential Real Estate Teams &amp; Brokerages
                      </option>
                      <option value="commercial_real_estate">
                        Commercial Real Estate Brokerage &amp; CRE Leasing
                      </option>
                    </>
                  )}
                  <option value="__custom__">
                    + Custom Target ICP (Type your own)...
                  </option>
                </select>
              )}
            </div>

            {!isProductMarketingActive && (
              <div className="md:col-span-3 space-y-1.5">
                <label className="text-zinc-300 font-semibold block">
                  Focus Polarity
                </label>
                <div className="grid grid-cols-3 gap-1 bg-[#050507] p-1 rounded-xl border border-white/[0.1]">
                  {(
                    [
                      { val: "both", label: "Both" },
                      { val: "residential", label: "Residential" },
                      { val: "commercial", label: "Commercial" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => setEditBusinessType(opt.val)}
                      className={`py-1.5 rounded-lg text-[11px] font-semibold transition ${
                        editBusinessType === opt.val
                          ? "bg-white text-black font-bold shadow-sm"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className={isProductMarketingActive ? "md:col-span-4 space-y-1.5" : "md:col-span-2 space-y-1.5"}>
              <label className="text-zinc-300 font-semibold block">
                Target US States
              </label>
              <input
                type="text"
                value={editStates}
                onChange={(e) => setEditStates(e.target.value)}
                placeholder="e.g. TX, FL, CA, NY"
                className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3.5 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
              />
            </div>

            <div className={isProductMarketingActive ? "md:col-span-4 space-y-1.5" : "md:col-span-3 space-y-1.5"}>
              <label className="text-zinc-300 font-semibold block">
                Target Cities <span className="text-zinc-500 font-normal">(Optional)</span>
              </label>
              <input
                type="text"
                value={editCities}
                onChange={(e) => setEditCities(e.target.value)}
                placeholder="e.g. Austin, Los Angeles, New York, Miami"
                className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3.5 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
              />
            </div>
          </div>

          {/* Row 2: Custom Search Keywords + Scale & Team Size */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <div className={isHvacActive || isProductMarketingActive ? "md:col-span-8 space-y-1.5" : "md:col-span-6 space-y-1.5"}>
              <label className="text-zinc-300 font-semibold block">
                Custom Target ICP Keywords (Comma-separated)
              </label>
              <input
                type="text"
                value={editKeywords}
                onChange={(e) => setEditKeywords(e.target.value)}
                placeholder={
                  isProductMarketingActive
                    ? "e.g. digital marketing agency, social media marketing, content creation studio, b2b saas"
                    : "e.g. residential property management company, real estate brokerage, luxury vacation rental management"
                }
                className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3.5 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
              />
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <label className="text-zinc-300 font-semibold block">
                Min Team Size
              </label>
              <input
                type="number"
                min="1"
                max="500"
                value={editMinEmployees ?? ""}
                onChange={(e) => setEditMinEmployees(e.target.value ? Number(e.target.value) : null)}
                placeholder="e.g. 3+"
                className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
              />
            </div>

            <div className="md:col-span-2 space-y-1.5">
              <label className="text-zinc-300 font-semibold block">
                Max Team Size
              </label>
              <input
                type="number"
                min="1"
                max="1000"
                value={editMaxEmployees ?? ""}
                onChange={(e) => setEditMaxEmployees(e.target.value ? Number(e.target.value) : null)}
                placeholder="e.g. 50"
                className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
              />
            </div>

            {!isHvacActive && !isProductMarketingActive && (
              <div className="md:col-span-2 space-y-1.5">
                <label className="text-zinc-300 font-semibold block">
                  Min Doors / Units
                </label>
                <input
                  type="number"
                  min="5"
                  max="5000"
                  value={editMinDoors ?? ""}
                  onChange={(e) => setEditMinDoors(e.target.value ? Number(e.target.value) : null)}
                  placeholder="e.g. 50+"
                  className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
                />
              </div>
            )}
          </div>

          {/* Row 2b: Custom Decision-Maker Titles & Core Service Offerings */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs pt-0.5">
            <div className="md:col-span-6 space-y-1.5">
              <label className="text-zinc-300 font-semibold block">
                Decision-Maker Titles (Comma-separated)
              </label>
              <input
                type="text"
                value={editTargetTitles}
                onChange={(e) => setEditTargetTitles(e.target.value)}
                placeholder={
                  isProductMarketingActive
                    ? "Founder, Co-Founder, CEO, Agency Owner, Head of Growth, Creative Director"
                    : isHvacActive
                    ? "Owner, Founder, President, Operations Manager, Service Manager"
                    : "Broker Owner, Founder, Managing Partner, Principal Broker, Director"
                }
                className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3.5 py-2 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
              />
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {(isProductMarketingActive
                  ? ["Founder", "Co-Founder", "CEO", "Agency Owner", "Head of Growth", "Marketing Director", "Creative Director"]
                  : isHvacActive
                  ? ["Owner", "Founder", "President", "Operations Manager", "General Manager", "Service Manager"]
                  : ["Broker Owner", "Founder", "Managing Partner", "Principal Broker", "Director", "Operations Manager"]
                ).map((titleChip) => {
                  const hasTitle = editTargetTitles
                    .toLowerCase()
                    .split(",")
                    .map((s) => s.trim())
                    .includes(titleChip.toLowerCase());
                  return (
                    <button
                      key={titleChip}
                      type="button"
                      onClick={() => {
                        const list = editTargetTitles
                          .split(",")
                          .map((s) => s.trim())
                          .filter(Boolean);
                        if (hasTitle) {
                          setEditTargetTitles(
                            list.filter((t) => t.toLowerCase() !== titleChip.toLowerCase()).join(", ")
                          );
                        } else {
                          setEditTargetTitles([...list, titleChip].join(", "));
                        }
                      }}
                      className={`px-2 py-0.5 rounded-md border text-[10px] font-medium transition cursor-pointer ${
                        hasTitle
                          ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                          : "bg-white/[0.03] border-white/[0.08] text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {hasTitle ? "✓ " : "+ "}
                      {titleChip}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="md:col-span-6 space-y-1.5">
              <label className="text-zinc-300 font-semibold block">
                {isProductMarketingActive
                  ? "Product Focus & Target Segment"
                  : `Core Service Offerings (${isHvacActive ? "HVAC Trade Focus" : "Real Estate Focus"})`}
              </label>
              <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-xl bg-[#050507] border border-white/[0.1]">
                {(isProductMarketingActive
                  ? [
                      { key: "fbsniper", label: "FBSniper Fit" },
                      { key: "astraventa_voice", label: "Astraventa Voice Fit" },
                      { key: "digital_agencies", label: "Digital & Marketing Agencies" },
                      { key: "content_creators", label: "Content & YouTube Creators" },
                      { key: "b2b_saas", label: "B2B SaaS / Tech" },
                      { key: "ecommerce_resellers", label: "E-Commerce & Resellers" },
                    ]
                  : isHvacActive
                  ? [
                      { key: "replacement", label: "AC & System Replacement" },
                      { key: "installation", label: "New HVAC Installation" },
                      { key: "repair", label: "AC & Heating Repair" },
                      { key: "maintenance", label: "Maintenance Plans" },
                      { key: "emergency", label: "24/7 Emergency Dispatch" },
                      { key: "indoor_air_quality", label: "Indoor Air Quality / Ducts" },
                    ]
                  : [
                      { key: "property_management", label: "Property Management" },
                      { key: "str_vacation_rental", label: "Airbnb / Vacation Rentals" },
                      { key: "residential_sales", label: "Residential Brokerage" },
                      { key: "commercial_leasing", label: "Commercial CRE Leasing" },
                      { key: "corporate_housing", label: "Corporate / Mid-Term Stays" },
                    ]
                ).map((srv) => {
                  const active = selectedOfferings.includes(srv.key);
                  return (
                    <button
                      key={srv.key}
                      type="button"
                      onClick={() => {
                        setSelectedOfferings((prev) =>
                          prev.includes(srv.key)
                            ? prev.filter((k) => k !== srv.key)
                            : [...prev, srv.key]
                        );
                      }}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition cursor-pointer ${
                        active
                          ? "bg-white text-black font-bold border-white shadow-sm"
                          : "bg-zinc-900/80 border-white/[0.08] text-zinc-300 hover:border-white/[0.2]"
                      }`}
                    >
                      {active ? "✓ " : ""}
                      {srv.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Row 3: Strict Negative Exclusions + Minimum ICP Score */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
            <div className="md:col-span-8 space-y-1.5">
              <label className="text-zinc-300 font-semibold flex items-center justify-between">
                <span>Strict Negative Exclusions (Agencies, Directories &amp; Off-Niche Vendors Blocked)</span>
              </label>
              <input
                type="text"
                value={editNegativeKeywords}
                onChange={(e) => setEditNegativeKeywords(e.target.value)}
                placeholder={
                  isProductMarketingActive
                    ? "directory, job board, wikipedia, news publication, government, non-profit, real estate brokerage"
                    : "web design, digital marketing agency, seo agency, software vendor, directory, mortgage, title company"
                }
                className="w-full bg-[#050507] border border-white/[0.1] rounded-xl px-3.5 py-2.5 text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-zinc-400"
              />
            </div>

            <div className="md:col-span-4 space-y-1.5">
              <label className="text-zinc-300 font-semibold block">
                Minimum ICP Quality Score: <span className="text-white font-mono">{editMinScore}/100</span>
              </label>
              <input
                type="range"
                min="40"
                max="90"
                step="5"
                value={editMinScore}
                onChange={(e) => setEditMinScore(Number(e.target.value))}
                className="w-full accent-zinc-200 mt-2.5"
              />
            </div>
          </div>

          {/* Row 4: Vertical-Specific Quick-Fill Templates & Persistent Saved ICP Presets */}
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] uppercase tracking-wider font-semibold text-zinc-500 mr-1">
                {isProductMarketingActive
                  ? "Product Marketing Quick-Fill Presets:"
                  : isHvacActive
                  ? "HVAC Quick-Fill Presets:"
                  : "Real Estate Quick-Fill Presets:"}
              </span>
              {(isProductMarketingActive
                ? [
                    {
                      label: "Digital Marketing & Social Media Agencies",
                      kw: "digital marketing agency, social media marketing agency, performance marketing agency, creative marketing agency",
                      sub: "product_marketing",
                      bType: "both" as const,
                      doors: null,
                      offerings: ["digital_agencies", "astraventa_voice"],
                    },
                    {
                      label: "Content Creation & YouTube Studios",
                      kw: "content creation agency, youtube production agency, video marketing studio, creator management agency",
                      sub: "product_marketing",
                      bType: "both" as const,
                      doors: null,
                      offerings: ["content_creators", "astraventa_voice"],
                    },
                    {
                      label: "FBSniper — Used Car Dealers & Resellers",
                      kw: "used car dealership, independent auto dealer, pre owned cars lot, buy here pay here auto dealer",
                      sub: "product_marketing",
                      bType: "both" as const,
                      doors: null,
                      offerings: ["fbsniper", "ecommerce_resellers"],
                    },
                    {
                      label: "Astraventa Voice — B2B SaaS & Tech",
                      kw: "b2b saas company, ai automation agency, software consulting firm, lead generation agency",
                      sub: "product_marketing",
                      bType: "both" as const,
                      doors: null,
                      offerings: ["astraventa_voice", "b2b_saas"],
                    },
                  ]
                : isHvacActive
                ? [
                    {
                      label: "Residential AC & Heating Replacement",
                      kw: "residential HVAC contractor, AC replacement and installation company, heating and air conditioning company, heat pump installation company",
                      sub: "hvac_replacement",
                      bType: "residential" as const,
                      doors: null,
                      offerings: ["replacement", "installation"],
                    },
                    {
                      label: "24/7 Emergency HVAC Dispatch",
                      kw: "24 7 emergency HVAC repair company, after hours emergency AC repair, same day HVAC service contractor, emergency furnace repair company",
                      sub: "hvac_emergency",
                      bType: "both" as const,
                      doors: null,
                      offerings: ["repair", "emergency"],
                    },
                    {
                      label: "Commercial HVAC & Refrigeration",
                      kw: "commercial HVAC contractor, commercial refrigeration company, rooftop unit mechanical contractor, commercial chillers",
                      sub: "commercial_hvac",
                      bType: "commercial" as const,
                      doors: null,
                      offerings: ["commercial", "maintenance", "installation"],
                    },
                  ]
                : [
                    {
                      label: "Property Management (50+ Doors)",
                      kw: "residential property management company, full service property management, single family property management, buildium property management, appfolio property management",
                      sub: "property_management",
                      bType: "both" as const,
                      doors: 50,
                      offerings: ["property_management"],
                    },
                    {
                      label: "Real Estate Brokerages & Teams",
                      kw: "independent real estate brokerage, luxury real estate brokerage, real estate team broker owner, boutique real estate agency",
                      sub: "residential_real_estate",
                      bType: "residential" as const,
                      doors: null,
                      offerings: ["residential_sales"],
                    },
                    {
                      label: "STR & Vacation Rental Managers",
                      kw: "vacation rental management company, short term rental property management, luxury cabin and villa management, direct booking vacation rentals",
                      sub: "airbnb_str",
                      bType: "residential" as const,
                      doors: null,
                      offerings: ["str_vacation_rental"],
                    },
                    {
                      label: "Commercial Real Estate (CRE)",
                      kw: "commercial real estate brokerage, commercial property management firm, retail and office leasing brokerage, industrial real estate broker",
                      sub: "commercial_real_estate",
                      bType: "commercial" as const,
                      doors: null,
                      offerings: ["commercial_leasing"],
                    },
                  ]
              ).map((tpl) => {
                const isSelected = editSubNiche === tpl.sub && editKeywords === tpl.kw;
                return (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={async () => {
                      setEditKeywords(tpl.kw);
                      setEditSubNiche(tpl.sub);
                      setEditBusinessType(tpl.bType);
                      setEditMinDoors(tpl.doors);
                      setSelectedOfferings(tpl.offerings);
                      setIsCustomSubNicheMode(false);
                      setSuccessBanner(`Applied & saved "${tpl.label}" ICP configuration.`);
                      if (!canEditRules) return;
                      const statesArr = editStates.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
                      const citiesArr = editCities.split(",").map((c) => c.trim()).filter(Boolean);
                      const kwsArr = tpl.kw.split(",").map((k) => k.trim()).filter(Boolean);
                      const negsArr = editNegativeKeywords.split(",").map((k) => k.trim()).filter(Boolean);
                      const titlesArr = editTargetTitles.split(",").map((t) => t.trim()).filter(Boolean);
                      const res = await updateRuleTargetingAction({
                        states: statesArr.length > 0 ? statesArr : ["TX"],
                        cities: citiesArr,
                        minScore: editMinScore,
                        keywords: kwsArr,
                        negativeKeywords: negsArr,
                        subNiche: tpl.sub,
                        businessType: tpl.bType,
                        gate,
                        minEmployees: editMinEmployees,
                        maxEmployees: editMaxEmployees,
                        minDoors: isHvacActive ? null : tpl.doors,
                        targetTitles: titlesArr,
                        serviceOfferings: tpl.offerings,
                      });
                      if (res.ok && res.rule) {
                        setActiveRule(res.rule);
                        const refreshed = await getLatestReviewLeadsAction();
                        if (refreshed.ok && refreshed.leads) {
                          setLeads(refreshed.leads as any);
                          setTotalReviewCount(refreshed.totalCount || refreshed.leads.length);
                          setCrmReadyCount((refreshed as any).crmReadyCount ?? refreshed.leads.length);
                        }
                      }
                    }}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition cursor-pointer ${
                      isSelected
                        ? "bg-white text-black font-bold border-white shadow-sm"
                        : "border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.08] hover:border-white/[0.18] text-zinc-300"
                    }`}
                  >
                    {tpl.label}
                  </button>
                );
              })}

              {/* Render DB-Persisted Saved ICP History for Active Vertical */}
              {savedPresets.map((cp) => {
                const isSelected = selectedPresetId === cp.id;
                return (
                  <div
                    key={cp.id}
                    onClick={() => handleApplySavedPreset(cp)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] transition cursor-pointer ${
                      isSelected
                        ? "bg-white text-black font-bold border-white shadow-sm"
                        : "border-cyan-500/30 bg-cyan-950/20 text-cyan-200 hover:bg-cyan-950/40"
                    }`}
                    title={`States: ${(cp.states || []).join(", ")} | Keywords: ${(cp.keywords || []).slice(0, 2).join(", ")}`}
                  >
                    <Sparkles className="w-2.5 h-2.5" />
                    <span>{cp.label}</span>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteCustomPreset(cp.id, e)}
                      className="text-zinc-400 hover:text-rose-400 ml-0.5 p-0.5 rounded cursor-pointer"
                      title="Delete saved preset"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}

              {/* Save Current ICP Set Button */}
              {!showSavePresetInput ? (
                <button
                  type="button"
                  onClick={() => setShowSavePresetInput(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-dashed border-emerald-500/40 hover:border-emerald-400 text-emerald-300 hover:text-emerald-200 text-[11px] font-semibold transition cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>Save Current ICP Set</span>
                </button>
              ) : null}
            </div>

            {/* Inline Mini-Form to Save Current ICP */}
            {showSavePresetInput && (
              <div className="flex items-center gap-2 p-2 rounded-xl bg-black/60 border border-white/[0.15] max-w-md">
                <input
                  type="text"
                  placeholder={
                    isHvacActive
                      ? "Preset name (e.g. Texas Residential HVAC 5-50)"
                      : "Preset name (e.g. My Saved Real Estate ICP)"
                  }
                  value={presetLabelInput}
                  onChange={(e) => setPresetLabelInput(e.target.value)}
                  className="flex-1 bg-transparent text-xs text-white placeholder-zinc-500 focus:outline-none font-medium px-2 py-1"
                  autoFocus
                />
                <button
                  type="button"
                  disabled={!presetLabelInput.trim() || savingPreset}
                  onClick={handleSaveCustomPreset}
                  className="px-3 py-1 rounded-lg bg-white text-black text-[11px] font-bold hover:bg-zinc-200 disabled:opacity-40 cursor-pointer"
                >
                  {savingPreset ? "Saving..." : "Save"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowSavePresetInput(false);
                    setPresetLabelInput("");
                  }}
                  className="p-1 text-zinc-400 hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Owner-Controlled Must-Have Quality Gate */}
        <div className="p-4 rounded-xl bg-[#09090b] border border-zinc-800/90 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>Qualification Criteria &amp; Must-Have Gate</span>
              </div>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Select what every {isProductMarketingActive ? "Product Marketing" : isHvacActive ? "HVAC" : "Real Estate"} lead <strong className="text-zinc-200">must have</strong> to qualify and enter your CRM.
              </p>
            </div>
            <span className="text-[11px] text-emerald-400 font-semibold shrink-0">
              {GATE_FIELDS.filter(
                (f) =>
                  !((isHvacActive || isProductMarketingActive) && f === "requireHighValueProperty") &&
                  !(isProductMarketingActive && f === "requireDirectPhone") &&
                  gate[f]
              ).length + (gate.customMustHaves?.length || 0)} Mandatory Rules Active
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {GATE_FIELDS.filter(
              (f) =>
                !((isHvacActive || isProductMarketingActive) && f === "requireHighValueProperty") &&
                !(isProductMarketingActive && f === "requireDirectPhone")
            ).map((field) => {
              const active = gate[field];
              const meta = GATE_META[field];
              const displayLabel =
                (isHvacActive || isProductMarketingActive) && field === "requireBleedingAds"
                  ? "Active Ad Spend (Google / Meta Ads)"
                  : meta.label;
              return (
                <button
                  key={field}
                  type="button"
                  disabled={isPending}
                  onClick={() => handleToggleGateField(field)}
                  title={meta.description}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                    active
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40 shadow-sm"
                      : "bg-zinc-900/90 text-zinc-400 border-zinc-800 hover:border-zinc-700 hover:text-zinc-200"
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded flex items-center justify-center border ${
                      active
                        ? "bg-emerald-500 border-emerald-400 text-black"
                        : "border-zinc-600 bg-zinc-950"
                    }`}
                  >
                    {active && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                  <span>{displayLabel}</span>
                  {active && (
                    <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                      Must
                    </span>
                  )}
                </button>
              );
            })}

            {/* Custom Must-Have Rules */}
            {(gate.customMustHaves || []).map((customRule) => (
              <div
                key={customRule}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border bg-emerald-500/15 text-emerald-300 border-emerald-500/40 shadow-sm"
              >
                <span className="w-3.5 h-3.5 rounded flex items-center justify-center border bg-emerald-500 border-emerald-400 text-black">
                  <Check className="w-2.5 h-2.5 stroke-[3]" />
                </span>
                <span>{customRule}</span>
                <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                  Must
                </span>
                {canEditRules && (
                  <button
                    type="button"
                    onClick={() => handleRemoveCustomGateRule(customRule)}
                    className="ml-0.5 text-emerald-300/70 hover:text-white transition"
                    title="Remove custom requirement"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}

            {/* Add Custom Requirement Trigger / Input */}
            {canEditRules && (
              showCustomGateInput ? (
                <form
                  onSubmit={handleAddCustomGateRule}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1"
                >
                  <input
                    type="text"
                    autoFocus
                    value={customGateText}
                    onChange={(e) => setCustomGateText(e.target.value)}
                    placeholder="e.g., Commercial Focus, Licensed..."
                    className="w-44 bg-transparent text-xs text-white placeholder-zinc-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded bg-white px-2 py-0.5 text-[11px] font-bold text-black hover:bg-zinc-200"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowCustomGateInput(false);
                      setCustomGateText("");
                    }}
                    className="text-zinc-400 hover:text-white p-0.5"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowCustomGateInput(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-dashed border-zinc-700 bg-zinc-900/50 text-zinc-300 hover:border-zinc-500 hover:text-white transition"
                >
                  <Plus className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Custom Requirement</span>
                </button>
              )
            )}
          </div>
        </div>

        {/* Optional / Preferred Signals Gateway (Boosts Priority — Never Blocks Leads) */}
        <div className="p-4 rounded-xl bg-[#09090b] border border-cyan-500/20 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="text-xs font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-cyan-400" />
                <span>Optional / Preferred Signals (Boosts Priority — Never Blocks Leads)</span>
              </div>
              <p className="text-[11px] text-zinc-400 mt-0.5">
                Select signals you <strong className="text-zinc-200">prefer</strong> to find. Matching leads get boosted to the top, while leads without them still pass normally.
              </p>
            </div>
            <span className="text-[11px] text-cyan-400 font-semibold shrink-0">
              {GATE_FIELDS.filter(
                (f) =>
                  f !== "requirePhone" &&
                  f !== "requireWebsite" &&
                  !((isHvacActive || isProductMarketingActive) && f === "requireHighValueProperty") &&
                  !(isProductMarketingActive && f === "requireDirectPhone") &&
                  preferredGate[f]
              ).length + (preferredGate.customMustHaves?.length || 0)} Preferred Signals Active
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {GATE_FIELDS.filter(
              (f) =>
                f !== "requirePhone" &&
                f !== "requireWebsite" &&
                !((isHvacActive || isProductMarketingActive) && f === "requireHighValueProperty") &&
                !(isProductMarketingActive && f === "requireDirectPhone")
            ).map((field) => {
              const active = preferredGate[field];
              const meta = GATE_META[field];
              const displayLabel =
                field === "requireBleedingAds"
                  ? isHvacActive || isProductMarketingActive
                    ? "Running Paid Ads (Google / Meta)"
                    : "Running Paid Ads (Google / Meta / Zillow)"
                  : meta.label;
              return (
                <button
                  key={`pref_${field}`}
                  type="button"
                  disabled={isPending}
                  onClick={() => handleTogglePreferredField(field)}
                  title={`Optional preference: ${meta.description}`}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                    active
                      ? "bg-cyan-500/15 text-cyan-200 border-cyan-500/40 shadow-sm"
                      : "bg-zinc-900/90 text-zinc-400 border-zinc-800 hover:border-zinc-700 hover:text-zinc-200"
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded flex items-center justify-center border ${
                      active
                        ? "bg-cyan-500 border-cyan-400 text-black"
                        : "border-zinc-600 bg-zinc-950"
                    }`}
                  >
                    {active && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                  <span>{displayLabel}</span>
                  {active && (
                    <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 font-bold">
                      Prefer
                    </span>
                  )}
                </button>
              );
            })}

            {(preferredGate.customMustHaves || []).map((customPref) => (
              <div
                key={`cpref_${customPref}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border bg-cyan-500/15 text-cyan-200 border-cyan-500/40 shadow-sm"
              >
                <span className="w-3.5 h-3.5 rounded flex items-center justify-center border bg-cyan-500 border-cyan-400 text-black">
                  <Check className="w-2.5 h-2.5 stroke-[3]" />
                </span>
                <span>{customPref}</span>
                <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-300 font-bold">
                  Prefer
                </span>
                {canEditRules && (
                  <button
                    type="button"
                    onClick={() => handleRemoveCustomPreferredRule(customPref)}
                    className="ml-0.5 text-cyan-300/70 hover:text-white transition cursor-pointer"
                    title="Remove preference"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}

            {canEditRules &&
              (showCustomPrefInput ? (
                <form
                  onSubmit={handleAddCustomPreferredRule}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-zinc-900 px-2 py-1"
                >
                  <input
                    type="text"
                    autoFocus
                    value={customPrefText}
                    onChange={(e) => setCustomPrefText(e.target.value)}
                    placeholder={
                      isHvacActive
                        ? "e.g., Financing Available, ServiceTitan, 5+ Trucks..."
                        : "e.g., AppFolio, 50+ Doors, 24/7 Concierge..."
                    }
                    className="w-52 bg-transparent text-xs text-white placeholder-zinc-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded bg-cyan-400 px-2 py-0.5 text-[11px] font-bold text-black hover:bg-cyan-300 cursor-pointer"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowCustomPrefInput(false);
                      setCustomPrefText("");
                    }}
                    className="text-zinc-400 hover:text-white p-0.5 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowCustomPrefInput(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-dashed border-cyan-500/30 bg-zinc-900/50 text-cyan-300 hover:border-cyan-400 hover:text-cyan-200 transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Custom Preference</span>
                </button>
              ))}
          </div>
        </div>

        {/* Active Rules Snapshot Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 p-3.5 rounded-xl bg-[#09090b] border border-zinc-800 text-xs">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
              <MapPin className="w-3.5 h-3.5 text-zinc-400" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">Target Geography</div>
              <div className="text-zinc-200 font-medium truncate" title={locationSummary}>
                {locationSummary}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
              <Search className="w-3.5 h-3.5 text-zinc-400" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">Search Keywords</div>
              <div className="text-zinc-200 font-medium truncate" title={editKeywords}>
                {editKeywords.split(",")[0]?.trim() || activeNicheName}
                {editKeywords.split(",").filter(Boolean).length > 1
                  ? ` +${editKeywords.split(",").filter(Boolean).length - 1} more`
                  : ""}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
              <Building className="w-3.5 h-3.5 text-zinc-400" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">Focus &amp; Vertical</div>
              <div className="text-zinc-200 font-medium truncate">
                {isProductMarketingActive
                  ? editSubNiche && editSubNiche !== "product_marketing"
                    ? editSubNiche
                    : "Product Marketing (Custom ICP)"
                  : editSubNiche === "airbnb_active_hosts"
                  ? "Active Airbnb & Direct Hosts"
                  : editSubNiche === "airbnb_str_vrm" || editSubNiche === "airbnb_str"
                  ? "Vacation Rental Mgmt (24/7 AI)"
                  : editSubNiche === "corporate_housing_mtr"
                  ? "Corporate & Mid-Term (MTR)"
                  : editSubNiche === "str_cohost_hospitality"
                  ? "Boutique STR Co-Hosting"
                  : editSubNiche === "property_management"
                  ? "50+ Doors Property Mgmt"
                  : editBusinessType === "commercial"
                  ? `${activeNicheName} (Commercial)`
                  : editBusinessType === "residential"
                  ? `${activeNicheName} (Residential)`
                  : activeNicheName}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">CRM Quality Gate</div>
              <div className="text-zinc-200 font-medium truncate">
                {GATE_FIELDS.filter((f) => gate[f])
                  .map((f) => GATE_META[f].shortLabel)
                  .join(" + ") || "Score"}{" "}
                &bull; &ge;{minScore}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
              <Users className="w-3.5 h-3.5 text-cyan-400" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">Target Team Size</div>
              <div className="text-zinc-200 font-medium truncate">
                {editMinEmployees ? `${editMinEmployees}+` : "1+"}
                {editMaxEmployees ? ` to ${editMaxEmployees}` : "+"} Staff
              </div>
            </div>
          </div>
        </div>

        {/* Action Controls: Presets + Custom Lead Count Input + Primary Launch Button */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pt-1">
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-zinc-300 block">
              How many candidates should the engine scan &amp; qualify? (Presets or Custom Count)
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl bg-[#09090b] p-1 border border-zinc-800">
                {[10, 25, 50, 100].map((count) => (
                  <button
                    key={count}
                    type="button"
                    disabled={isPending}
                    onClick={() => handlePresetCount(count)}
                    className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all ${
                      targetCount === count
                        ? "bg-zinc-800 text-white shadow-sm font-bold"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {count}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 bg-[#09090b] border border-zinc-800 rounded-xl px-3 py-1.5">
                <span className="text-[11px] text-zinc-400 font-medium">Custom:</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  disabled={isPending}
                  value={customCountInput}
                  onChange={(e) => handleCustomCountChange(e.target.value)}
                  className="w-16 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-xs font-bold text-white text-center focus:outline-none focus:border-white"
                />
                <span className="text-[11px] text-zinc-500">leads (1–200)</span>
              </div>
            </div>
          </div>

          {/* Primary Solid Button */}
          <button
            type="button"
            disabled={isPending || isRunningDiscovery}
            onClick={handleStartDiscovery}
            className={`w-full lg:w-auto flex items-center justify-center gap-2.5 px-8 py-3.5 rounded-xl font-bold text-xs tracking-wide shadow-lg transition-all ${
              isPending || isRunningDiscovery
                ? "bg-zinc-800 text-zinc-400 cursor-not-allowed border border-zinc-700"
                : "bg-white hover:bg-zinc-200 text-black shadow-black/40 active:scale-[0.98]"
            }`}
          >
            {isPending || isRunningDiscovery ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-zinc-400" />
                <span>
                  Crawling &amp; Verifying {targetCount} {activeNicheName} Leads (Live)...
                </span>
              </>
            ) : (
              <>
                <Zap className="w-4 h-4 fill-black text-black" />
                <span>Find &amp; Qualify {targetCount} {activeNicheName} Leads</span>
              </>
            )}
          </button>
        </div>

        {/* Autonomous 24/7 Auto-Pilot Mode (Owner-Only, Runs Even Offline) */}
        {isOwnerOrManager && autopilotDraft && autopilotSnap && (
          <div className="p-4 rounded-xl bg-[#07080d] border border-white/[0.1] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center border ${
                    autopilotDraft.masterEnabled
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"
                      : "bg-zinc-900 border-zinc-800 text-zinc-400"
                  }`}
                >
                  <Bot className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs font-bold text-white flex items-center gap-2">
                    <span>Autonomous Auto-Pilot Lead Replenishment</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase tracking-wider border ${
                        autopilotDraft.masterEnabled
                          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                          : "bg-amber-500/10 text-amber-300 border-amber-500/30"
                      }`}
                    >
                      {autopilotDraft.masterEnabled ? "24/7 Active (Even Offline)" : "Auto-Pilot OFF"}
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400">
                    Automatically detects when a caller&apos;s untouched leads hit zero (or before shift starts), runs your saved ICP rules in the background, and loads verified 75+/80+ leads straight into their CRM queue.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const nextMaster = !autopilotDraft.masterEnabled;
                    const noneEnabled = autopilotDraft.targets.every((t) => !t.enabled);
                    const nextCfg: LeadAutopilotConfig = {
                      ...autopilotDraft,
                      masterEnabled: nextMaster,
                      targets:
                        nextMaster && noneEnabled
                          ? autopilotDraft.targets.map((t) => ({ ...t, enabled: true }))
                          : autopilotDraft.targets,
                    };
                    setAutopilotDraft(nextCfg);
                    void handleSaveAutopilotConfig(nextCfg);
                  }}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    autopilotDraft.masterEnabled
                      ? "bg-emerald-500 text-black border-emerald-400 hover:bg-emerald-400"
                      : "bg-zinc-900 text-zinc-200 border-zinc-700 hover:bg-zinc-800"
                  }`}
                >
                  {autopilotDraft.masterEnabled ? "Auto-Pilot: ON" : "Turn Auto-Pilot ON"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAutopilotPanel((prev) => !prev)}
                  className="px-3 py-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:bg-zinc-800 text-xs font-semibold text-zinc-300 cursor-pointer flex items-center gap-1"
                >
                  <span>{showAutopilotPanel ? "Hide Callers" : `Configure (${autopilotSnap.callers.length})`}</span>
                  {showAutopilotPanel ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            {showAutopilotPanel && (
              <div className="space-y-2.5 pt-2 border-t border-white/[0.06]">
                {autopilotSnap.callers.length === 0 ? (
                  <div className="text-xs text-zinc-500 py-2">
                    No active cold callers configured yet. Add callers in Team &amp; Settings first.
                  </div>
                ) : (
                  autopilotSnap.callers.map((caller) => {
                    const t = autopilotDraft.targets.find((x) => x.memberId === caller.memberId);
                    if (!t) return null;
                    const isRunningNow = runningAutopilotKey === caller.memberId || t.lastStatus === "RUNNING";

                    return (
                      <div
                        key={caller.memberId}
                        className="p-3 rounded-xl bg-black/60 border border-white/[0.08] flex flex-col xl:flex-row xl:items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-start sm:items-center gap-3 min-w-0">
                          <button
                            type="button"
                            onClick={() => updateAutopilotTarget(caller.memberId, { enabled: !t.enabled })}
                            className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition shrink-0 cursor-pointer ${
                              t.enabled
                                ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                                : "bg-zinc-900 text-zinc-500 border-zinc-700 hover:text-zinc-300"
                            }`}
                            title="Toggle autonomous refill monitoring for this caller"
                          >
                            {t.enabled ? "Auto: ON" : "Auto: OFF"}
                          </button>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-white">{caller.memberName}</span>
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                                  caller.freshCount === 0
                                    ? "bg-rose-500/20 text-rose-300 border-rose-500/40 animate-pulse"
                                    : caller.freshCount <= t.triggerBelowFresh
                                    ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                }`}
                              >
                                {caller.freshCount} Fresh Leads
                              </span>
                              <span className="text-[10px] text-zinc-500">
                                {caller.activePipelineCount} in active follow-up
                              </span>
                              {t.lastStatus && t.lastStatus !== "IDLE" && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-300">
                                  {t.lastStatus}
                                </span>
                              )}
                            </div>
                            {t.lastMessage && (
                              <p className="text-[11px] text-zinc-400 truncate mt-0.5" title={t.lastMessage}>
                                {t.lastMessage}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <label className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-400">
                            <span>If Fresh &le;</span>
                            <input
                              type="number"
                              min={0}
                              max={50}
                              value={t.triggerBelowFresh}
                              onChange={(e) =>
                                updateAutopilotTarget(caller.memberId, {
                                  triggerBelowFresh: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-11 bg-black border border-zinc-700 rounded px-1.5 py-0.5 text-white font-bold text-center"
                            />
                          </label>

                          <label className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-400">
                            <span>Load Batch</span>
                            <input
                              type="number"
                              min={10}
                              max={200}
                              step={5}
                              value={t.targetBatchCount}
                              onChange={(e) =>
                                updateAutopilotTarget(caller.memberId, {
                                  targetBatchCount: Math.max(10, Math.min(200, Number(e.target.value) || 100)),
                                })
                              }
                              className="w-14 bg-black border border-zinc-700 rounded px-1.5 py-0.5 text-white font-bold text-center"
                            />
                          </label>

                          <label className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-400">
                            <span>Min ICP</span>
                            <select
                              value={t.minIcpScore}
                              onChange={(e) =>
                                updateAutopilotTarget(caller.memberId, {
                                  minIcpScore: Number(e.target.value),
                                })
                              }
                              className="bg-black border border-zinc-700 rounded px-1.5 py-0.5 text-white font-bold"
                            >
                              {[65, 70, 75, 80, 85, 90].map((s) => (
                                <option key={s} value={s}>
                                  {s}+
                                </option>
                              ))}
                            </select>
                          </label>

                          {allMarkets.length > 0 && (
                            <select
                              value={t.marketId || activeMarket?.id || ""}
                              onChange={(e) =>
                                updateAutopilotTarget(caller.memberId, { marketId: e.target.value })
                              }
                              className="bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-200 max-w-[140px]"
                            >
                              {allMarkets.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                          )}

                          <label className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-400">
                            <span>Shift</span>
                            <select
                              value={t.preShiftHourPkt === null || t.preShiftHourPkt === undefined ? "" : String(t.preShiftHourPkt)}
                              onChange={(e) =>
                                updateAutopilotTarget(caller.memberId, {
                                  preShiftHourPkt: e.target.value === "" ? null : Number(e.target.value),
                                })
                              }
                              className="bg-black border border-zinc-700 rounded px-1.5 py-0.5 text-white font-semibold"
                            >
                              <option value="">24/7 Anytime</option>
                              <option value="20">Before 8 PM PKT</option>
                              <option value="21">Before 9 PM PKT</option>
                              <option value="22">Before 10 PM PKT</option>
                              <option value="23">Before 11 PM PKT</option>
                              <option value="0">Before 12 AM PKT</option>
                            </select>
                          </label>

                          <button
                            type="button"
                            disabled={isRunningNow}
                            onClick={() => handleTriggerAutopilotNow(caller.memberId)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white hover:bg-zinc-200 text-black font-bold text-[11px] transition disabled:opacity-50 cursor-pointer"
                            title="Save rule & load fresh leads matching this caller's Min ICP immediately"
                          >
                            {isRunningNow ? (
                              <RefreshCw className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3 fill-black" />
                            )}
                            <span>{isRunningNow ? "Running..." : "Top Up Now"}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  {autopilotSavedFeedback && (
                    <span className="text-[11px] font-bold text-emerald-400 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30">
                      ✓ Rules Saved Successfully
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={savingAutopilot}
                    onClick={() => handleSaveAutopilotConfig()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200 font-bold text-[11px] transition cursor-pointer"
                  >
                    {savingAutopilot ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                    <span>Save Auto-Pilot Rules</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Interactive Live Discovery & Crawl Console Widget */}
        {(showTerminal || isRunningDiscovery || terminalLogs.length > 0) && (
          <div className="pt-2">
            <DiscoveryTerminal
              runId={activeRunId}
              isRunning={isRunningDiscovery}
              logs={terminalLogs}
              counters={liveCounters}
              elapsedSeconds={elapsedSeconds}
              onClose={() => setShowTerminal(false)}
              onClear={() => setTerminalLogs([])}
            />
          </div>
        )}

        {/* Error / Provider Quota Alert Banner */}
        {errorMsg && (
          <div className="p-5 rounded-2xl bg-rose-950/40 border border-rose-800/80 text-xs text-rose-200 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-bold text-sm text-white">
                    {errorMsg.includes("limit") || errorMsg.includes("quota") || errorMsg.includes("432")
                      ? "⚠️ Search API Quota Exceeded (Plan Limit Reached)"
                      : "Lead Discovery Stopped"}
                  </div>
                  <p className="text-zinc-300 leading-relaxed">{errorMsg}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-rose-400 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(errorMsg.includes("limit") ||
              errorMsg.includes("quota") ||
              errorMsg.includes("432") ||
              errorMsg.includes("API key")) && (
              <form onSubmit={handleSaveApiKey} className="pt-2 border-t border-rose-900/40 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  placeholder="Paste fresh Tavily API Key (tvly-...)"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  className="flex-1 bg-black/60 border border-rose-900/80 rounded-xl px-3.5 py-2 text-xs font-mono text-white placeholder-zinc-500 focus:outline-none focus:border-rose-400"
                />
                <button
                  type="submit"
                  disabled={isSavingKey || !apiKeyInput.trim()}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow transition-all disabled:opacity-50"
                >
                  {isSavingKey ? "Saving..." : "Update Key & Clear Limit"}
                </button>
                <a
                  href="https://tavily.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-2 text-center text-xs text-cyan-400 hover:text-cyan-300 underline font-medium"
                >
                  Get free key (1,000 searches/mo) →
                </a>
              </form>
            )}
          </div>
        )}

        {/* API Key Update Success Banner */}
        {keySaveSuccess && (
          <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-800/80 text-xs text-emerald-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{keySaveSuccess}</span>
            </div>
            <button onClick={() => setKeySaveSuccess(null)} className="text-emerald-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Post-Discovery Summary & CRM Action Flow */}
        {(runSummary || successBanner) && (
          <div className="p-5 rounded-xl bg-emerald-950/25 border border-emerald-500/40 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-bold text-white">
                    {successBanner || "Lead Discovery Completed"}
                  </div>
                  <p className="text-xs text-zinc-300 mt-0.5">
                    Qualified leads are automatically placed in your <strong className="text-white">Leads CRM (Ready to Call)</strong> queue.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {allMembers.length > 0 && (
                  <button
                    type="button"
                    disabled={distributing}
                    onClick={handleAutoDistributeFromDiscover}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-100 border border-zinc-700 font-semibold text-xs transition"
                  >
                    {distributing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Users className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    <span>
                      {isProductMarketingActive ? "Auto-Assign to Marketing Team" : "Auto-Assign to Callers"}
                    </span>
                  </button>
                )}

                <Link
                  href="/caller"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs transition shadow-sm"
                >
                  <span>Open Leads CRM &amp; Start Calling ({crmReadyCount})</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>

            {runSummary && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-emerald-500/20 text-xs">
                <div className="p-3 rounded-lg bg-[#09090b]/80 border border-zinc-800">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-400">Candidates Scanned</div>
                  <div className="text-lg font-extrabold text-white mt-0.5">{runSummary.totalScanned}</div>
                </div>
                <div className="p-3 rounded-lg bg-[#09090b]/80 border border-emerald-500/30">
                  <div className="text-[10px] uppercase tracking-wider text-emerald-400">
                    Passed Gate &rarr; Added to CRM
                  </div>
                  <div className="text-lg font-extrabold text-emerald-300 mt-0.5">
                    {runSummary.qualifiedCount} Leads
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#09090b]/80 border border-zinc-800">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                    Blocked (Missing Must-Haves / Duplicate)
                  </div>
                  <div className="text-lg font-extrabold text-zinc-300 mt-0.5">
                    {runSummary.rejectedCount} Filtered Out
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Qualified Leads Stream */}
      <div className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-zinc-800 pb-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Building className="w-4 h-4 text-emerald-400" />
              <span>Qualified {activeNicheName} Leads (Passed Must-Have Gate)</span>
            </h2>
            <span className="px-2.5 py-0.5 rounded-full bg-zinc-800 text-zinc-200 text-xs font-semibold">
              {totalReviewCount} in review
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {allMembers.length > 0 && (
              <div className="flex items-center gap-1.5 bg-[#09090b] border border-zinc-800 rounded-xl px-2.5 py-1.5 text-xs">
                <Users className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="text-zinc-400 font-medium">Assign Approved To:</span>
                <select
                  value={selectedCallerId}
                  onChange={(e) => setSelectedCallerId(e.target.value)}
                  className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-xs font-semibold text-white focus:outline-none focus:border-zinc-500"
                >
                  <option value="">Unassigned Pool (Auto-Distribute Later)</option>
                  {assignableMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.role === "PRODUCT_MARKETING" ? "Product Marketing" : m.role})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {leads.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSelectAll}
                  className="px-2.5 py-1.5 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-200 font-medium transition cursor-pointer"
                >
                  {selectedLeadIds.size === leads.length ? "Deselect All" : "Select All"}
                </button>
                {leads.length >= 10 && (
                  <button
                    type="button"
                    onClick={() => handleSelectCount(10)}
                    className="px-2.5 py-1.5 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300 transition cursor-pointer"
                  >
                    Select 10
                  </button>
                )}
                {leads.length >= 20 && (
                  <button
                    type="button"
                    onClick={() => handleSelectCount(20)}
                    className="px-2.5 py-1.5 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300 transition cursor-pointer"
                  >
                    Select 20
                  </button>
                )}
                {leads.length >= 25 && (
                  <button
                    type="button"
                    onClick={() => handleSelectCount(25)}
                    className="px-2.5 py-1.5 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300 transition cursor-pointer"
                  >
                    Select 25
                  </button>
                )}
                {selectedLeadIds.size > 0 && (
                  <button
                    type="button"
                    onClick={handleClearSelection}
                    className="text-xs text-zinc-400 hover:text-white underline px-1 cursor-pointer"
                  >
                    Clear ({selectedLeadIds.size})
                  </button>
                )}
                <button
                  type="button"
                  disabled={bulkApproving}
                  onClick={handleBulkApprove}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs transition shadow-sm cursor-pointer"
                >
                  {bulkApproving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {selectedLeadIds.size > 0
                      ? `Approve Selected (${selectedLeadIds.size}) & Move to CRM`
                      : `Approve All (${totalReviewCount || leads.length}) & Move to CRM`}
                  </span>
                </button>
              </div>
            )}

            <Link
              href="/caller"
              className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 transition-colors px-2 py-1"
            >
              <span>Open Leads CRM ({crmReadyCount})</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {leads.length === 0 ? (
          <div className="p-12 rounded-2xl border border-zinc-800 bg-[#121215] text-center space-y-3">
            <Search className="w-8 h-8 text-zinc-600 mx-auto" />
            <h3 className="text-sm font-semibold text-zinc-200">
              No leads waiting in staging
            </h3>
            <p className="text-xs text-zinc-500 max-w-md mx-auto">
              {crmReadyCount > 0
                ? `All approved leads have been moved to your Leads CRM queue (${crmReadyCount} ready to dial). Find more leads above whenever you want.`
                : `Choose your desired lead quantity above and click "Find & Qualify Leads" to discover verified companies.`}
            </p>
            {crmReadyCount > 0 && (
              <div className="pt-2">
                <Link
                  href="/caller"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-zinc-200 text-black font-bold text-xs shadow-md transition"
                >
                  <span>Open Leads CRM ({crmReadyCount} Ready)</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {leads.map((lead) => {
              const score = lead.icpScore ?? 0;
              const isHigh = score >= 75;
              const phone = lead.best?.phone || lead.phoneDisplay;
              const email = lead.best?.email || null;
              const decisionMaker = lead.owner?.name || lead.best?.name || null;
              const isApprovedInCrm =
                lead.status === "APPROVED" ||
                lead.status === "CALLING" ||
                lead.status === "CONNECTED" ||
                lead.status === "MEETING_BOOKED";
              const assignedName = (lead as any).assignedMemberName || null;
              const isSelected = selectedLeadIds.has(lead.id);

              return (
                <div
                  key={lead.id}
                  className={`rounded-xl border p-4 space-y-3 shadow-md transition-all flex flex-col justify-between ${
                    isSelected
                      ? "border-emerald-500/80 bg-emerald-950/20 ring-1 ring-emerald-500/40"
                      : "border-zinc-800 hover:border-zinc-700 bg-[#121215]"
                  }`}
                >
                  <div className="space-y-2.5">
                    {/* Top Row: Checkbox + Name + Score Badge */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectLead(lead.id)}
                          aria-label={`Select ${lead.name}`}
                          className="mt-1 h-4 w-4 rounded border-zinc-700 bg-zinc-900 text-emerald-500 focus:ring-emerald-500 cursor-pointer shrink-0 accent-emerald-500"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <h4 className="text-sm font-bold text-white truncate" title={lead.name}>
                              {lead.name}
                            </h4>
                          </div>
                          <div className="text-[11px] text-zinc-400 flex items-center gap-2 mt-0.5">
                            <span className="flex items-center gap-1 truncate">
                              <MapPin className="w-3 h-3 text-zinc-500 shrink-0" />
                              <span>
                                {[lead.city, lead.state].filter(Boolean).join(", ") || states[0] || "US"}
                              </span>
                            </span>
                            <a
                              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                                `${lead.name} ${(lead as any).address || ""} ${lead.city || ""} ${lead.state || ""}`
                              )}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[10px] text-zinc-300 hover:text-white hover:underline flex items-center gap-0.5 shrink-0"
                              title="Verify Google Maps Profile & Reviews"
                            >
                              <span>Maps</span>
                              <ExternalLink className="w-2.5 h-2.5" />
                            </a>
                          </div>
                        </div>
                      </div>

                      <div
                        className={`px-2 py-1 rounded-lg text-xs font-extrabold shrink-0 border ${
                          isHigh
                            ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                            : "bg-zinc-800 text-zinc-200 border-zinc-700"
                        }`}
                        title="Deterministic ICP Fit Score"
                      >
                        {score}/100
                      </div>
                    </div>

                    {/* Website Link */}
                    {lead.website && (
                      <div className="text-xs">
                        <a
                          href={lead.website}
                          target="_blank"
                          rel="noreferrer"
                          className="text-zinc-300 hover:text-white hover:underline flex items-center gap-1.5 truncate text-[11px]"
                        >
                          <Globe className="w-3 h-3 text-zinc-500 shrink-0" />
                          <span className="truncate">{lead.website.replace(/^https?:\/\/(www\.)?/, "")}</span>
                        </a>
                      </div>
                    )}

                    {/* Primary Contact Block: Email-First for Product Marketing, Phone-First for Cold Calling */}
                    {isProductMarketingActive ? (
                      email ? (
                        <button
                          type="button"
                          onClick={() => copyPhone(email, lead.id)}
                          className="flex items-center justify-between w-full p-2.5 rounded-lg bg-[#09090b] hover:bg-zinc-900 border border-violet-500/30 hover:border-violet-400/60 text-xs transition cursor-pointer text-left group"
                          title="Click to copy business email"
                        >
                          <div className="font-mono text-violet-300 group-hover:text-violet-200 font-semibold flex items-center gap-1.5 min-w-0">
                            <Mail className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                            <span className="truncate">{email}</span>
                          </div>
                          <div className="text-zinc-400 group-hover:text-white flex items-center gap-1 text-[11px] shrink-0 ml-2">
                            {copiedPhoneId === lead.id ? (
                              <span className="text-emerald-400 font-semibold flex items-center gap-1">
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                                <span>Copied!</span>
                              </span>
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </div>
                        </button>
                      ) : gate.requirePhone && phone ? (
                        <button
                          type="button"
                          onClick={() => copyPhone(phone, lead.id)}
                          className="flex items-center justify-between w-full p-2.5 rounded-lg bg-[#09090b] hover:bg-zinc-900 border border-zinc-800 hover:border-emerald-500/40 text-xs transition cursor-pointer text-left group"
                          title="Click to copy phone number"
                        >
                          <div className="font-mono text-emerald-400 group-hover:text-emerald-300 font-bold flex items-center gap-1.5">
                            <Phone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span>{phone}</span>
                          </div>
                          <Copy className="w-3.5 h-3.5 text-zinc-400" />
                        </button>
                      ) : (
                        <div className="text-[11px] text-zinc-400 p-2 rounded bg-[#09090b]/60 border border-zinc-800/60 flex items-center gap-1.5">
                          <Globe className="w-3 h-3 text-emerald-400 shrink-0" />
                          <span>Verified website match (open site to view contact form)</span>
                        </div>
                      )
                    ) : phone ? (
                      <button
                        type="button"
                        onClick={() => copyPhone(phone, lead.id)}
                        className="flex items-center justify-between w-full p-2.5 rounded-lg bg-[#09090b] hover:bg-zinc-900 border border-zinc-800 hover:border-emerald-500/40 text-xs transition cursor-pointer text-left group"
                        title="Click to copy phone number"
                      >
                        <div className="font-mono text-emerald-400 group-hover:text-emerald-300 font-bold flex items-center gap-1.5">
                          <Phone className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span>{phone}</span>
                        </div>
                        <div className="text-zinc-400 group-hover:text-white flex items-center gap-1 text-[11px]">
                          {copiedPhoneId === lead.id ? (
                            <span className="text-emerald-400 font-semibold flex items-center gap-1">
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Copied!</span>
                            </span>
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </div>
                      </button>
                    ) : (
                      <div className="text-[11px] text-zinc-500 italic p-2 rounded bg-[#09090b]/60 border border-zinc-800/60">
                        No published phone number found
                      </div>
                    )}

                    {/* Verified Signals (Dynamic & Niche-Agnostic) */}
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      {!isProductMarketingActive && phone && (
                        (lead as any).hasDirectContact || lead.facts?.direct_mobile_found?.value === "YES" ? (
                          <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold inline-flex items-center gap-1">
                            <Check className="w-2.5 h-2.5" />
                            <span>Direct / Mobile Line</span>
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-emerald-950/60 text-emerald-300 border border-emerald-800/60 font-medium inline-flex items-center gap-1">
                            <Check className="w-2.5 h-2.5" />
                            <span>Phone Verified</span>
                          </span>
                        )
                      )}
                      {!isProductMarketingActive && lead.facts?.str_vacation_rental?.value === "YES" && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/40 font-semibold inline-flex items-center gap-1">
                          <span>Airbnb / STR Portfolio</span>
                        </span>
                      )}
                      {!isProductMarketingActive && lead.facts?.commercial?.value === "YES" && lead.facts?.residential?.value !== "YES" && (
                        <span className="px-2 py-0.5 rounded bg-cyan-950/60 text-cyan-300 border border-cyan-800/60 font-semibold inline-flex items-center gap-1">
                          <span>Commercial Focus</span>
                        </span>
                      )}
                      {!isProductMarketingActive && lead.facts?.residential?.value === "YES" && lead.facts?.commercial?.value !== "YES" && (
                        <span className="px-2 py-0.5 rounded bg-teal-950/60 text-teal-300 border border-teal-800/60 font-semibold inline-flex items-center gap-1">
                          <span>Residential Focus</span>
                        </span>
                      )}
                      {!isProductMarketingActive && lead.facts?.active_listings?.value && lead.facts.active_listings.value !== "UNKNOWN" && (
                        <span className="px-2 py-0.5 rounded bg-emerald-950/60 text-emerald-300 border border-emerald-700/60 font-semibold inline-flex items-center gap-1">
                          <span>{lead.facts.active_listings.value} Active Listings</span>
                        </span>
                      )}
                      {!isProductMarketingActive && lead.facts?.sold_listings?.value && lead.facts.sold_listings.value !== "UNKNOWN" && (
                        <span className="px-2 py-0.5 rounded bg-sky-950/60 text-sky-300 border border-sky-700/60 font-semibold inline-flex items-center gap-1">
                          <span>{lead.facts.sold_listings.value} Sold</span>
                        </span>
                      )}
                      {!isProductMarketingActive && lead.facts?.doors_managed?.value && lead.facts.doors_managed.value !== "UNKNOWN" && !lead.facts?.active_listings?.value && (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 text-zinc-200 border border-zinc-700 font-semibold inline-flex items-center gap-1">
                          <span>~{lead.facts.doors_managed.value} Doors/Listings</span>
                        </span>
                      )}
                      {lead.facts?.google_ads?.value === "YES" && (
                        <span className="px-2 py-0.5 rounded bg-amber-950/60 text-amber-300 border border-amber-700/60 font-semibold">
                          Google Ads
                        </span>
                      )}
                      {lead.facts?.meta_ads?.value === "YES" && (
                        <span className="px-2 py-0.5 rounded bg-blue-950/60 text-blue-300 border border-blue-700/60 font-semibold">
                          Meta Ads
                        </span>
                      )}
                      {(lead.facts?.lead_form?.value === "YES" || lead.facts?.quote_form?.value === "YES") && (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 text-zinc-300 border border-zinc-700 font-medium">
                          Lead Form
                        </span>
                      )}
                      {lead.facts?.employees?.value && lead.facts.employees.value !== "UNKNOWN" && (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 text-zinc-200 border border-zinc-700 font-medium inline-flex items-center gap-1">
                          <Users className="w-2.5 h-2.5 text-cyan-400" />
                          <span>{lead.facts.employees.value} Staff</span>
                        </span>
                      )}
                      {lead.website && (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 text-zinc-300 border border-zinc-800 font-medium inline-flex items-center gap-1">
                          <Check className="w-2.5 h-2.5 text-emerald-400" />
                          <span>Website Live</span>
                        </span>
                      )}
                      {decisionMaker && (
                        <span className="px-2 py-0.5 rounded bg-zinc-900 text-zinc-200 border border-zinc-700 font-medium flex items-center gap-1">
                          <User className="w-2.5 h-2.5 text-emerald-400" />
                          {decisionMaker}
                        </span>
                      )}
                      {email && (
                        <span
                          className="px-2 py-0.5 rounded bg-zinc-900 text-zinc-300 border border-zinc-800 font-medium flex items-center gap-1 truncate max-w-[180px]"
                          title={email}
                        >
                          <Mail className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
                          <span className="truncate">{email}</span>
                        </span>
                      )}
                      {assignedName && (
                        <span className="px-2 py-0.5 rounded bg-indigo-950/60 text-indigo-300 border border-indigo-800/60 font-semibold flex items-center gap-1">
                          <Users className="w-2.5 h-2.5 text-indigo-400" />
                          Assigned: {assignedName}
                        </span>
                      )}
                    </div>

                    {/* Cold Caller Intelligence Summary */}
                    {lead.researchSummary && (
                      <div className="text-[11px] text-zinc-300 bg-[#09090b] p-2.5 rounded-lg border border-zinc-800/80 line-clamp-2 leading-relaxed">
                        {lead.researchSummary}
                      </div>
                    )}
                  </div>

                  {/* Card Footer: Evidence + CRM Status / Actions */}
                  <div className="pt-2.5 border-t border-zinc-800/80 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setEvidenceCompanyId(lead.id)}
                      className="text-[11px] font-semibold text-zinc-400 hover:text-zinc-200 flex items-center gap-1 transition-colors"
                    >
                      <FileText className="w-3 h-3 text-zinc-400" />
                      <span>{lead.evidenceCount || 0} Evidence Citations</span>
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={actionLoadingId === lead.id}
                        onClick={() => handleQuickReject(lead.id)}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-zinc-900 hover:bg-rose-950/60 text-zinc-400 hover:text-rose-300 border border-zinc-800 hover:border-rose-800 transition-colors"
                        title="Discard lead from staging"
                      >
                        Discard
                      </button>

                      <button
                        type="button"
                        disabled={actionLoadingId === lead.id}
                        onClick={() => handleQuickApprove(lead.id)}
                        className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-black shadow-sm transition-colors flex items-center gap-1.5"
                        title="Approve and move lead into Leads CRM"
                      >
                        {actionLoadingId === lead.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle className="w-3.5 h-3.5" />
                        )}
                        <span>Approve &amp; Move to CRM &rarr;</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Optional Manual Intake Accordion */}
      <div className="pt-4 border-t border-zinc-800/80">
        <button
          type="button"
          onClick={() => setShowManualIntake(!showManualIntake)}
          className="flex items-center justify-between w-full p-3 rounded-xl bg-[#121215] border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-300 font-semibold transition-colors"
        >
          <span className="flex items-center gap-2">
            <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />
            <span>Have specific company websites to inspect? Paste domains or URLs manually</span>
          </span>
          {showManualIntake ? (
            <ChevronUp className="w-4 h-4 text-zinc-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-zinc-400" />
          )}
        </button>

        {showManualIntake && (
          <div className="p-4 mt-2 rounded-xl bg-[#09090b] border border-zinc-800 animate-in fade-in duration-200">
            <CandidateForm />
          </div>
        )}
      </div>
    </div>
  );
}
