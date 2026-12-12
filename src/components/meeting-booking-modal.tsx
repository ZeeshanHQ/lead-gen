"use client";

import React, { useState, useEffect, useTransition, useMemo, useRef } from "react";
import type { CallerLeadView } from "@/server/repo/caller";
import type { MeetingPlatform, MeetingRecord, MeetingStatus } from "@/server/repo/meetings";
import {
  DEFAULT_CALENDLY_CONFIG,
  buildCalendlyPrefillUrl,
  resolveCalendlyUrlForWorkflow,
  type CalendlyConfig,
} from "@/server/domain/calendly";
import {
  bookDiscoveryMeetingAction,
  bookCalendlyScheduledMeetingAction,
  getCompanyMeetingsAction,
  updateMeetingOutcomeAction,
  markLeadNoShowRecoveryAction,
} from "@/app/caller/actions";
import { buildPresetFollowUpIso } from "@/components/crm-lead-sheet";
import {
  X,
  Calendar,
  Video,
  Clock,
  CheckCircle2,
  AlertCircle,
  Loader2,
  User,
  History,
  ExternalLink,
  Copy,
  Check,
  RotateCcw,
  UserX,
  Link2,
} from "lucide-react";

interface MeetingBookingModalProps {
  isOpen: boolean;
  onClose: () => void;
  lead: CallerLeadView;
  actorName: string;
  isEmailOutreach?: boolean;
  nicheKey?: string;
  nicheName?: string;
  calendlyConfig?: CalendlyConfig | null;
  onMeetingBooked?: (result: {
    meetingId: string;
    followUpDate: string;
    updatedNotes: string;
    nextStatus?: string;
  }) => void;
  onNoShowRecovered?: (result: {
    companyId: string;
    nextStatus: string;
    updatedFollowUp: string | null;
    updatedNotes?: string;
  }) => void;
}

// Strictly video/online demo channels — Phone Call & In-Person removed per workflow spec
const PLATFORM_OPTIONS: { id: MeetingPlatform; label: string; icon: React.ElementType }[] = [
  { id: "CALENDLY", label: "Calendly", icon: Calendar },
  { id: "GOOGLE_MEET", label: "Google Meet", icon: Video },
  { id: "ZOOM", label: "Zoom", icon: Video },
];

export function MeetingBookingModal({
  isOpen,
  onClose,
  lead,
  actorName,
  isEmailOutreach = false,
  nicheKey,
  nicheName,
  calendlyConfig,
  onMeetingBooked,
  onNoShowRecovered,
}: MeetingBookingModalProps) {
  const [isPending, startTransition] = useTransition();
  const [bookingMode, setBookingMode] = useState<"CALENDLY" | "MANUAL">("CALENDLY");
  const [meetingAt, setMeetingAt] = useState<string>("");
  const [platform, setPlatform] = useState<MeetingPlatform>("CALENDLY");
  const [meetingUrl, setMeetingUrl] = useState<string>("");
  const [attendeeName, setAttendeeName] = useState<string>("");
  const [attendeeEmail, setAttendeeEmail] = useState<string>("");
  const [prepNotes, setPrepNotes] = useState<string>("");
  const [sendConfirmationEmail, setSendConfirmationEmail] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [pastMeetings, setPastMeetings] = useState<MeetingRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [rescheduleTargetId, setRescheduleTargetId] = useState<string | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState<string>("");
  const [noShowNote, setNoShowNote] = useState<string>("");
  const autoBookedRef = useRef<boolean>(false);

  const activeCalendlyUrl = useMemo(
    () =>
      resolveCalendlyUrlForWorkflow(calendlyConfig ?? DEFAULT_CALENDLY_CONFIG, {
        isEmailOutreach,
        nicheKey,
        marketName: nicheName,
      }),
    [calendlyConfig, isEmailOutreach, nicheKey, nicheName]
  );

  useEffect(() => {
    if (!isOpen || !lead) return;
    autoBookedRef.current = false;
    setErrorMsg(null);
    setStatusBanner(null);
    setRescheduleTargetId(null);
    setNoShowNote("");

    const initialIso = buildPresetFollowUpIso("TOMORROW", lead.state);
    setMeetingAt(initialIso);
    setRescheduleDate(initialIso);

    const defaultName = lead.bestContact?.name?.trim() || "";
    setAttendeeName(defaultName);

    let defaultEmail = lead.bestContact?.email?.trim() || "";
    if (!defaultEmail && lead.notes) {
      const match = lead.notes.match(/Email:\s*([^\s•\n]+@[^\s•\n]+)/i);
      if (match && match[1]) {
        defaultEmail = match[1].trim();
      }
    }
    setAttendeeEmail(defaultEmail);
    setSendConfirmationEmail(Boolean(defaultEmail));

    let initialPrep = "";
    if (lead.painIdentified) {
      initialPrep = `Pain: ${lead.painIdentified}`;
    } else if (lead.facts?.["pain_point"]) {
      initialPrep = `Pain: ${lead.facts["pain_point"]}`;
    }
    setPrepNotes(initialPrep);

    if (activeCalendlyUrl) {
      setBookingMode("CALENDLY");
      setPlatform("CALENDLY");
      setMeetingUrl(activeCalendlyUrl);
    } else {
      setBookingMode("MANUAL");
      setPlatform("GOOGLE_MEET");
      setMeetingUrl("");
    }

    setLoadingHistory(true);
    getCompanyMeetingsAction(lead.companyId)
      .then((res) => {
        if (res.success && res.meetings) {
          setPastMeetings(res.meetings);
        } else {
          setPastMeetings([]);
        }
      })
      .catch(() => setPastMeetings([]))
      .finally(() => setLoadingHistory(false));
  }, [isOpen, lead, activeCalendlyUrl]);

  const prefilledCalendlyUrl = useMemo(() => {
    if (!activeCalendlyUrl) return "";
    return buildCalendlyPrefillUrl(activeCalendlyUrl, {
      name: attendeeName || lead?.name,
      email: attendeeEmail,
      companyName: lead?.name,
      notes: prepNotes,
      darkTheme: true,
    });
  }, [activeCalendlyUrl, attendeeName, attendeeEmail, lead?.name, prepNotes]);

  // Listen for live Calendly inline booking completion via postMessage (zero external tabs!)
  useEffect(() => {
    if (!isOpen || !lead || bookingMode !== "CALENDLY") return;

    const handleCalendlyMessage = (e: MessageEvent) => {
      if (typeof e.origin === "string" && !e.origin.includes("calendly.com")) return;
      const data = e.data;
      if (!data || typeof data !== "object") return;
      if (data.event === "calendly.event_scheduled" && !autoBookedRef.current) {
        autoBookedRef.current = true;
        const evUri = data?.payload?.event?.uri ? String(data.payload.event.uri) : null;
        const invUri = data?.payload?.invitee?.uri ? String(data.payload.invitee.uri) : null;

        setStatusBanner("Calendly slot confirmed! Syncing meeting & follow-up into CRM...");
        startTransition(async () => {
          const res = await bookCalendlyScheduledMeetingAction({
            companyId: lead.companyId,
            calendlyEventUri: evUri,
            calendlyInviteeUri: invUri,
            fallbackMeetingAt: meetingAt || new Date(Date.now() + 86_400_000).toISOString(),
            fallbackMeetingUrl: activeCalendlyUrl,
            attendeeName: attendeeName.trim() || null,
            attendeeEmail: attendeeEmail.trim() || null,
            bookedBy: actorName,
            prepNotes: prepNotes.trim() || null,
            sendConfirmationEmail: false, // Calendly sends its own official calendar invite
          });

          if (!res.success) {
            autoBookedRef.current = false;
            setErrorMsg(res.error || "Calendly booking succeeded, but CRM sync failed.");
            setStatusBanner(null);
            return;
          }

          if (onMeetingBooked && res.meetingId && res.followUpDate && res.updatedNotes) {
            onMeetingBooked({
              meetingId: res.meetingId,
              followUpDate: res.followUpDate,
              updatedNotes: res.updatedNotes,
              nextStatus: "MEETING_BOOKED",
            });
          }
          onClose();
        });
      }
    };

    window.addEventListener("message", handleCalendlyMessage);
    return () => window.removeEventListener("message", handleCalendlyMessage);
  }, [
    isOpen,
    lead,
    bookingMode,
    meetingAt,
    activeCalendlyUrl,
    attendeeName,
    attendeeEmail,
    actorName,
    prepNotes,
    onMeetingBooked,
    onClose,
  ]);

  if (!isOpen) return null;

  const validateMeetingUrl = (raw: string): string | null => {
    const clean = raw.trim();
    if (!clean) {
      return "Meeting Link / URL is required (Calendly, Google Meet, or Zoom).";
    }
    try {
      const parsed = new URL(clean);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "Meeting Link must start with https:// or http://";
      }
      return null;
    } catch {
      return "Please enter a valid Meeting URL (e.g. https://calendly.com/... or https://meet.google.com/...).";
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!meetingAt) {
      setErrorMsg("Please select a meeting date and time.");
      return;
    }

    const urlErr = validateMeetingUrl(meetingUrl);
    if (urlErr) {
      setErrorMsg(urlErr);
      return;
    }

    startTransition(async () => {
      const res = await bookDiscoveryMeetingAction({
        companyId: lead.companyId,
        meetingAt,
        platform,
        meetingUrl: meetingUrl.trim(),
        attendeeName: attendeeName.trim() || null,
        attendeeEmail: attendeeEmail.trim() || null,
        bookedBy: actorName,
        prepNotes: prepNotes.trim() || null,
        sendConfirmationEmail: sendConfirmationEmail && Boolean(attendeeEmail.trim()),
      });

      if (!res.success) {
        setErrorMsg(res.error || "Failed to book meeting");
        return;
      }

      if (onMeetingBooked && res.meetingId && res.followUpDate && res.updatedNotes) {
        onMeetingBooked({
          meetingId: res.meetingId,
          followUpDate: res.followUpDate,
          updatedNotes: res.updatedNotes,
          nextStatus: "MEETING_BOOKED",
        });
      }

      onClose();
    });
  };

  const handleCopyPrefilled = async () => {
    if (!prefilledCalendlyUrl) return;
    try {
      await navigator.clipboard.writeText(prefilledCalendlyUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleUpdateTrackedMeeting = (
    meetingId: string,
    status: MeetingStatus,
    newDate?: string
  ) => {
    setErrorMsg(null);
    startTransition(async () => {
      if (status === "NO_SHOW") {
        const res = await markLeadNoShowRecoveryAction({
          companyId: lead.companyId,
          meetingId,
          notes: noShowNote.trim() || "Prospect did not join scheduled meeting",
          actor: actorName,
        });
        if (!res.success) {
          setErrorMsg(res.error || "Could not log no-show follow-up");
          return;
        }
        setPastMeetings((prev) =>
          prev.map((m) => (m.id === meetingId ? { ...m, status: "NO_SHOW" } : m))
        );
        setStatusBanner("No-show recorded & follow-up scheduled — lead returned to your active queue.");
        if (onNoShowRecovered) {
          onNoShowRecovered({
            companyId: lead.companyId,
            nextStatus: "NURTURE",
            updatedFollowUp: res.updatedFollowUp || null,
            updatedNotes: res.updatedNotes,
          });
        }
        return;
      }

      const res = await updateMeetingOutcomeAction({
        meetingId,
        status,
        outcome: status === "ATTENDED" ? "QUALIFIED" : null,
        newMeetingAt: newDate || null,
        actor: actorName,
      });
      if (!res.success) {
        setErrorMsg(res.error || "Failed to update meeting status");
        return;
      }
      setPastMeetings((prev) =>
        prev.map((m) =>
          m.id === meetingId
            ? {
                ...m,
                status,
                ...(newDate ? { meetingAt: new Date(newDate) } : {}),
              }
            : m
        )
      );
      setRescheduleTargetId(null);
      setStatusBanner(
        status === "ATTENDED"
          ? "Marked meeting as Attended & Qualified."
          : "Meeting rescheduled & calendar follow-up updated."
      );
    });
  };

  const handleLegacyLeadNoShow = () => {
    setErrorMsg(null);
    startTransition(async () => {
      const res = await markLeadNoShowRecoveryAction({
        companyId: lead.companyId,
        notes: noShowNote.trim() || "Prospect did not attend scheduled meeting",
        actor: actorName,
      });
      if (!res.success) {
        setErrorMsg(res.error || "Failed to schedule no-show recovery");
        return;
      }
      if (onNoShowRecovered) {
        onNoShowRecovered({
          companyId: lead.companyId,
          nextStatus: "NURTURE",
          updatedFollowUp: res.updatedFollowUp || null,
          updatedNotes: res.updatedNotes,
        });
      }
      onClose();
    });
  };

  const activeLeadIsBooked =
    lead.status === "MEETING_BOOKED" &&
    !pastMeetings.some((m) => m.status === "SCHEDULED" || m.status === "RESCHEDULED");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/80 backdrop-blur-sm">
      <div className="w-full max-w-3xl bg-[#0e0f12] border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden max-h-[94vh] flex flex-col">
        {/* Sticky Header */}
        <div className="shrink-0 px-4 sm:px-6 py-3.5 border-b border-zinc-800/80 bg-zinc-950/80 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-white tracking-tight flex flex-wrap items-center gap-2">
                <span className="truncate">
                  {isEmailOutreach ? "Book Product Demo" : "Book Meeting"} &mdash; {lead.name}
                </span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold">
                  {activeCalendlyUrl ? "Calendly Connected" : "Video Link Required"}
                </span>
              </h3>
              <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                {lead.city ? `${lead.city}, ${lead.state}` : lead.state || "US Prospect"}{" "}
                {attendeeEmail ? `• ${attendeeEmail}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800/80 transition cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher Bar */}
        <div className="shrink-0 px-4 sm:px-6 py-2.5 border-b border-zinc-800/70 bg-[#121318] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="inline-flex items-center rounded-xl border border-zinc-800 bg-[#09090b] p-0.5">
            <button
              type="button"
              onClick={() => setBookingMode("CALENDLY")}
              className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer flex items-center gap-1.5 ${
                bookingMode === "CALENDLY"
                  ? "bg-emerald-500 text-black shadow-sm"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Book via Calendly (Inside CRM)</span>
            </button>
            <button
              type="button"
              onClick={() => setBookingMode("MANUAL")}
              className={`px-3 py-1.5 rounded-lg font-bold transition cursor-pointer flex items-center gap-1.5 ${
                bookingMode === "MANUAL"
                  ? "bg-white text-black shadow-sm"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>Log Meeting Link</span>
            </button>
          </div>

          {prefilledCalendlyUrl && (
            <button
              type="button"
              onClick={handleCopyPrefilled}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-700 hover:border-emerald-500/50 text-[11px] font-semibold text-zinc-200 transition cursor-pointer"
              title="Copy Calendly link pre-filled with this lead's name & email"
            >
              {copiedLink ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span className="text-emerald-300">Pre-filled Link Copied</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3 text-zinc-400" />
                  <span>Copy Pre-filled Calendly Link</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 text-xs flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {statusBanner && (
            <div className="p-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 text-emerald-200 text-xs flex items-center gap-2.5">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
              <span>{statusBanner}</span>
            </div>
          )}

          {/* Legacy No-Show Recovery Banner when lead is currently MEETING_BOOKED */}
          {activeLeadIsBooked && !loadingHistory && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-3.5 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-amber-200">
                  <UserX className="w-4 h-4 text-amber-400" />
                  <span>This lead is currently marked Meeting Booked</span>
                </div>
                <span className="text-[10px] text-amber-300/80">
                  If the prospect didn&apos;t show up, recover them to Follow-Up right here:
                </span>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={noShowNote}
                  onChange={(e) => setNoShowNote(e.target.value)}
                  placeholder="Optional no-show note (e.g. Didn't join call, follow up in 4h)..."
                  className="flex-1 rounded-lg border border-amber-500/30 bg-[#09090b] px-3 py-1.5 text-xs text-white placeholder-zinc-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={isPending}
                  onClick={handleLegacyLeadNoShow}
                  className="px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-black font-bold text-xs transition cursor-pointer shrink-0"
                >
                  Mark No-Show &amp; Follow Up (+4h)
                </button>
              </div>
            </div>
          )}

          {bookingMode === "CALENDLY" ? (
            <div className="space-y-3">
              {activeCalendlyUrl ? (
                <>
                  {/* Quick Editable Pre-fill Strip */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 text-xs">
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-zinc-400 mb-1">
                        Prospect Name (Pre-filled)
                      </label>
                      <input
                        type="text"
                        value={attendeeName}
                        onChange={(e) => setAttendeeName(e.target.value)}
                        placeholder="Decision maker name"
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-zinc-400 mb-1">
                        Prospect Email (Pre-filled)
                      </label>
                      <input
                        type="email"
                        value={attendeeEmail}
                        onChange={(e) => setAttendeeEmail(e.target.value)}
                        placeholder="prospect@company.com"
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase tracking-wider text-zinc-400 mb-1">
                        Prep Notes / Context
                      </label>
                      <input
                        type="text"
                        value={prepNotes}
                        onChange={(e) => setPrepNotes(e.target.value)}
                        placeholder="Pain points or pitch notes"
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Embedded Calendly Widget directly inside CRM */}
                  <div className="rounded-xl border border-emerald-500/25 bg-[#09090b] overflow-hidden">
                    <iframe
                      key={prefilledCalendlyUrl}
                      src={prefilledCalendlyUrl}
                      title="Calendly Scheduling"
                      className="w-full h-[460px] sm:h-[520px] border-0"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 pt-1">
                    <span>
                      Select the date &amp; time above &mdash; CRM automatically marks{" "}
                      <strong className="text-emerald-300">Meeting Booked</strong> upon confirmation.
                    </span>
                    <button
                      type="button"
                      onClick={() => setBookingMode("MANUAL")}
                      className="text-emerald-400 hover:underline font-semibold cursor-pointer"
                    >
                      Already booked? Log exact time &amp; link &rarr;
                    </button>
                  </div>
                </>
              ) : (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 p-5 text-center space-y-3">
                  <Calendar className="w-7 h-7 text-amber-400 mx-auto" />
                  <div className="text-sm font-bold text-white">
                    {isEmailOutreach
                      ? "Email Marketing Calendly link not configured yet"
                      : "Calendly link not configured yet"}
                  </div>
                  <p className="text-xs text-zinc-400 max-w-md mx-auto">
                    {isEmailOutreach
                      ? "Add your dedicated Email Outreach Calendly link under Settings -> Connected Apps (Calendly Integration), or log a Zoom / Google Meet link in the next tab."
                      : "Add your Calendly scheduling URL in Settings -> Connected Apps, or log a Zoom / Google Meet link."}
                  </p>
                  <button
                    type="button"
                    onClick={() => setBookingMode("MANUAL")}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs cursor-pointer"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>Enter Meeting Link Manually</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <form id="meeting-booking-form" onSubmit={handleManualSubmit} className="space-y-4">
              {/* Meeting Date & Platform Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                    Meeting Date &amp; Time <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={meetingAt}
                    onChange={(e) => setMeetingAt(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-800 bg-zinc-900/90 text-sm text-white focus:outline-none focus:border-emerald-500/60 focus:ring-1 focus:ring-emerald-500/30 transition"
                  />
                  <p className="text-[10px] text-zinc-500 mt-1">
                    Syncs directly with Sales Funnel, Kanban &amp; Follow-Up Tracker.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-300 mb-1.5">
                    Platform / Channel <span className="text-rose-400">*</span>
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {PLATFORM_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      const isSelected = platform === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setPlatform(opt.id);
                            if (opt.id === "CALENDLY" && activeCalendlyUrl && !meetingUrl.trim()) {
                              setMeetingUrl(activeCalendlyUrl);
                            }
                          }}
                          className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                            isSelected
                              ? "bg-emerald-500/15 border-emerald-500/50 text-emerald-300 shadow-sm"
                              : "bg-zinc-900/50 border-zinc-800/80 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/50"
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Mandatory Meeting Link / URL */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-zinc-300">
                    Meeting Link / URL <span className="text-rose-400">*</span>
                  </label>
                  {activeCalendlyUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setPlatform("CALENDLY");
                        setMeetingUrl(activeCalendlyUrl);
                      }}
                      className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 cursor-pointer"
                    >
                      Use Configured Calendly URL
                    </button>
                  )}
                </div>
                <input
                  type="url"
                  required
                  value={meetingUrl}
                  onChange={(e) => {
                    setMeetingUrl(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="https://calendly.com/... or https://meet.google.com/... or https://zoom.us/j/..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-zinc-800 bg-zinc-900/90 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500/60 focus:ring-1 focus:ring-emerald-500/30 transition"
                />
              </div>

              {/* Attendee Details */}
              <div className="p-3.5 sm:p-4 rounded-xl border border-zinc-800/80 bg-zinc-950/40 space-y-3">
                <div className="text-xs font-semibold text-zinc-300 uppercase tracking-wider flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-zinc-400" />
                  <span>Prospect Attendee Details</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      Decision Maker Name
                    </label>
                    <input
                      type="text"
                      value={attendeeName}
                      onChange={(e) => setAttendeeName(e.target.value)}
                      placeholder="e.g. Sarah Jenkins"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-900/90 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500/60 transition"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">
                      Prospect Email
                    </label>
                    <input
                      type="email"
                      value={attendeeEmail}
                      onChange={(e) => setAttendeeEmail(e.target.value)}
                      placeholder="founder@company.com"
                      className="w-full px-3 py-2 rounded-lg border border-zinc-800 bg-zinc-900/90 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500/60 transition"
                    />
                  </div>
                </div>

                {attendeeEmail.trim() && (
                  <label className="flex items-center gap-2.5 pt-1 text-xs text-zinc-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={sendConfirmationEmail}
                      onChange={(e) => setSendConfirmationEmail(e.target.checked)}
                      className="rounded border-zinc-700 bg-zinc-900 text-emerald-500 focus:ring-emerald-500/40"
                    />
                    <span>
                      Send calendar confirmation email to{" "}
                      <strong className="text-white">{attendeeEmail}</strong> immediately
                    </span>
                  </label>
                )}
              </div>

              {/* Prep Notes */}
              <div>
                <label className="block text-xs font-semibold text-zinc-300 mb-1.5 flex items-center justify-between">
                  <span>{isEmailOutreach ? "Demo Prep Notes & Context" : "Discovery Prep Notes & Pain Points"}</span>
                  <span className="text-[10px] text-zinc-500 font-normal">
                    Tracked in Monitor &amp; Pipeline
                  </span>
                </label>
                <textarea
                  rows={3}
                  value={prepNotes}
                  onChange={(e) => setPrepNotes(e.target.value)}
                  placeholder="Key pain points, current tools, goals for demo..."
                  className="w-full p-3 rounded-xl border border-zinc-800 bg-zinc-900/90 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500/60 focus:ring-1 focus:ring-emerald-500/30 transition resize-none leading-relaxed"
                />
              </div>
            </form>
          )}

          {/* Tracked Meetings & No-Show Recovery History */}
          {pastMeetings.length > 0 && (
            <div className="pt-3 border-t border-zinc-800/80 space-y-2.5">
              <div className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-zinc-400" />
                <span>Meeting Tracking &amp; Attendance ({pastMeetings.length})</span>
              </div>
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {pastMeetings.map((pm) => {
                  const isOpenMtg = pm.status === "SCHEDULED" || pm.status === "RESCHEDULED";
                  const isRescheduling = rescheduleTargetId === pm.id;
                  return (
                    <div
                      key={pm.id}
                      className="p-3 rounded-xl border border-zinc-800/80 bg-zinc-950/70 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-zinc-200 flex flex-wrap items-center gap-2">
                            <Clock className="w-3.5 h-3.5 text-zinc-400" />
                            <span>{new Date(pm.meetingAt).toLocaleString()}</span>
                            <span
                              className={`text-[9px] px-1.5 py-0.5 rounded font-bold uppercase ${
                                pm.status === "ATTENDED"
                                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                  : pm.status === "NO_SHOW"
                                  ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                                  : pm.status === "RESCHEDULED"
                                  ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                                  : "bg-zinc-800 text-zinc-200"
                              }`}
                            >
                              {pm.status}
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-400 mt-0.5">
                            {pm.platform} &bull; Booked by {pm.bookedBy}
                            {pm.attendeeName ? ` for ${pm.attendeeName}` : ""}
                          </div>
                        </div>

                        {pm.meetingUrl && (
                          <a
                            href={pm.meetingUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-emerald-400 hover:text-emerald-300 flex items-center gap-1 text-[11px] font-semibold"
                          >
                            <span>Join Link</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>

                      {/* 1-Click Attendance & No-Show Recovery Actions */}
                      {isOpenMtg && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-zinc-800/70">
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => handleUpdateTrackedMeeting(pm.id, "ATTENDED")}
                            className="px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 font-semibold text-[11px] cursor-pointer"
                          >
                            ✓ Mark Attended
                          </button>
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => handleUpdateTrackedMeeting(pm.id, "NO_SHOW")}
                            className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-300 font-semibold text-[11px] cursor-pointer flex items-center gap-1"
                            title="Marks No-Show and moves lead back into active Follow-Up queue (+4h)"
                          >
                            <UserX className="w-3 h-3" />
                            <span>No-Show &rarr; Follow-Up (+4h)</span>
                          </button>
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() =>
                              setRescheduleTargetId(isRescheduling ? null : pm.id)
                            }
                            className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold text-[11px] cursor-pointer flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Reschedule</span>
                          </button>
                        </div>
                      )}

                      {isRescheduling && (
                        <div className="flex flex-wrap items-center gap-2 pt-1.5">
                          <input
                            type="datetime-local"
                            value={rescheduleDate}
                            onChange={(e) => setRescheduleDate(e.target.value)}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-white"
                          />
                          <button
                            type="button"
                            disabled={!rescheduleDate || isPending}
                            onClick={() =>
                              handleUpdateTrackedMeeting(pm.id, "RESCHEDULED", rescheduleDate)
                            }
                            className="px-3 py-1 rounded-lg bg-sky-500 hover:bg-sky-400 text-black font-bold text-xs cursor-pointer"
                          >
                            Save New Time
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-zinc-800/80 bg-zinc-950/90 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isPending}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-zinc-400 hover:text-white hover:bg-zinc-800 transition cursor-pointer"
          >
            Close
          </button>

          {bookingMode === "MANUAL" ? (
            <button
              type="submit"
              form="meeting-booking-form"
              disabled={isPending}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs shadow-lg shadow-emerald-500/20 transition cursor-pointer disabled:opacity-50"
            >
              {isPending ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{isEmailOutreach ? "Saving Demo..." : "Booking Meeting..."}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{isEmailOutreach ? "Confirm Product Demo" : "Confirm Meeting"}</span>
                </>
              )}
            </button>
          ) : (
            activeCalendlyUrl && (
              <button
                type="button"
                disabled={isPending}
                onClick={() => setBookingMode("MANUAL")}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 font-semibold text-xs transition cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Log Specific Time / Zoom Link</span>
              </button>
            )
          )}
        </div>
      </div>
    </div>
  );
}
