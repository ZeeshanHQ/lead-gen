/**
 * Calendly Integration & Workflow-Specific Scheduling Links.
 *
 * Keeps Cold Callers (Real Estate) and Product Marketing (Email Outreach)
 * separated so each workflow embeds its own Calendly scheduling link cleanly
 * inside the CRM without opening external tabs.
 */

export interface CalendlyConfig {
  enabled: boolean;
  /** Default fallback scheduling link */
  defaultUrl: string;
  /** Dedicated link for Cold Callers (Real Estate / HVAC) */
  realEstateUrl: string;
  /** Dedicated link for Email Outreach (Product Marketing) */
  productMarketingUrl: string;
  /** Optional Calendly Personal Access Token for slot/event API sync */
  personalAccessToken: string;
  /** Optional Webhook signing key for /api/calendly/webhook verification */
  webhookSigningKey: string;
  /** Automatically mark MEETING_BOOKED when calendly.event_scheduled fires */
  autoSaveOnSchedule: boolean;
}

export const DEFAULT_REAL_ESTATE_CALENDLY_URL =
  "https://calendly.com/haider_shabbir/15min-walkthrough";

export const DEFAULT_CALENDLY_CONFIG: CalendlyConfig = {
  enabled: true,
  defaultUrl: DEFAULT_REAL_ESTATE_CALENDLY_URL,
  realEstateUrl: DEFAULT_REAL_ESTATE_CALENDLY_URL,
  productMarketingUrl: "",
  personalAccessToken: "",
  webhookSigningKey: "",
  autoSaveOnSchedule: true,
};

export function normalizeCalendlyUrl(raw: string | null | undefined): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.includes("calendly.com")) return `https://${trimmed}`;
  return trimmed;
}

export function resolveCalendlyUrlForWorkflow(
  config: Partial<CalendlyConfig> | null | undefined,
  opts: { isEmailOutreach?: boolean; nicheKey?: string; marketName?: string } = {}
): string {
  const merged = { ...DEFAULT_CALENDLY_CONFIG, ...(config || {}) };
  if (!merged.enabled) return "";

  const k = (opts.nicheKey || "").toLowerCase();
  const n = (opts.marketName || "").toLowerCase();
  const isPm =
    Boolean(opts.isEmailOutreach) ||
    k === "product_marketing" ||
    n.includes("product marketing") ||
    n.includes("fbsniper");

  if (isPm) {
    return normalizeCalendlyUrl(merged.productMarketingUrl);
  }

  return normalizeCalendlyUrl(merged.realEstateUrl || merged.defaultUrl);
}

/**
 * Builds a dark-themed Calendly inline embed URL pre-populated with prospect info
 * so reps never leave the CRM or re-type lead details.
 */
export function buildCalendlyPrefillUrl(
  baseUrl: string,
  opts: {
    name?: string | null;
    email?: string | null;
    companyName?: string | null;
    notes?: string | null;
    darkTheme?: boolean;
  }
): string {
  const clean = normalizeCalendlyUrl(baseUrl);
  if (!clean) return "";
  try {
    const u = new URL(clean);
    if (opts.name && opts.name.trim()) {
      u.searchParams.set("name", opts.name.trim());
    }
    if (opts.email && opts.email.trim()) {
      u.searchParams.set("email", opts.email.trim());
    }
    const extraContext = [opts.companyName?.trim(), opts.notes?.trim()]
      .filter(Boolean)
      .join(" — ")
      .slice(0, 240);
    if (extraContext) {
      u.searchParams.set("a1", extraContext);
    }
    u.searchParams.set("hide_event_type_details", "1");
    u.searchParams.set("hide_gdpr_banner", "1");
    if (opts.darkTheme !== false) {
      u.searchParams.set("background_color", "0e0f12");
      u.searchParams.set("text_color", "f4f4f5");
      u.searchParams.set("primary_color", "10b981");
    }
    return u.toString();
  } catch {
    return clean;
  }
}

export interface CalendlyScheduledDetails {
  startTimeIso: string | null;
  joinUrl: string | null;
  eventUri: string | null;
  inviteeEmail: string | null;
  inviteeName: string | null;
}

/**
 * Fetches exact scheduled start time & Google Meet/Zoom link from Calendly REST API v2
 * when a Personal Access Token is configured. Non-blocking safe fallback if PAT is empty.
 */
export async function fetchCalendlyEventDetails(
  personalAccessToken: string | null | undefined,
  eventUri?: string | null,
  inviteeUri?: string | null
): Promise<CalendlyScheduledDetails> {
  const result: CalendlyScheduledDetails = {
    startTimeIso: null,
    joinUrl: null,
    eventUri: eventUri || null,
    inviteeEmail: null,
    inviteeName: null,
  };
  const pat = (personalAccessToken || "").trim();
  if (!pat || (!eventUri && !inviteeUri)) return result;

  const headers = {
    Authorization: `Bearer ${pat}`,
    "Content-Type": "application/json",
  };

  try {
    if (eventUri && eventUri.startsWith("https://api.calendly.com/")) {
      const evRes = await fetch(eventUri, {
        headers,
        signal: AbortSignal.timeout(4000),
      });
      if (evRes.ok) {
        const json = await evRes.json();
        const resource = json?.resource;
        if (resource?.start_time) result.startTimeIso = String(resource.start_time);
        if (resource?.location?.join_url) {
          result.joinUrl = String(resource.location.join_url);
        }
      }
    }
    if (inviteeUri && inviteeUri.startsWith("https://api.calendly.com/")) {
      const invRes = await fetch(inviteeUri, {
        headers,
        signal: AbortSignal.timeout(4000),
      });
      if (invRes.ok) {
        const json = await invRes.json();
        const resource = json?.resource;
        if (resource?.email) result.inviteeEmail = String(resource.email).toLowerCase();
        if (resource?.name) result.inviteeName = String(resource.name);
      }
    }
  } catch {
    // Non-blocking fallback
  }

  return result;
}
