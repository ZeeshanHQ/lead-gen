import "server-only";

const INSTANTLY_BASE_URL = "https://api.instantly.ai/api/v2";

export interface InstantlyAccount {
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  status?: number | string | null;
  warmup_status?: number | string | null;
  warmup_score?: number | null;
  stat_warmup_score?: number | null;
  daily_limit?: number | null;
  provider_code?: number | null;
}

export interface InstantlyCampaign {
  id: string;
  name: string;
  status?: number | string | null;
  daily_limit?: number | null;
  email_list?: string[] | null;
  timestamp_created?: string | null;
  timestamp_updated?: string | null;
}

export interface InstantlyCampaignAnalytics {
  campaign_id?: string;
  campaign_name?: string;
  emails_sent_count?: number;
  open_count?: number;
  reply_count?: number;
  bounced_count?: number;
  unsubscribed_count?: number;
  new_leads_contacted_count?: number;
}

export interface InstantlyEmailRecord {
  id: string;
  timestamp_created?: string | null;
  timestamp_email?: string | null;
  subject?: string | null;
  lead?: string | null;
  from_address_email?: string | null;
  to_address_email_list?: string | null;
  eaccount?: string | null;
  campaign_id?: string | null;
  thread_id?: string | null;
  ue_type?: number | null; // 1 = sent, 2 = received reply, 3 = sent manually
  i_status?: number | null;
  ai_interest_value?: number | null;
  is_auto_reply?: number | boolean | null;
  body?: { text?: string | null; html?: string | null } | string | null;
  content_preview?: string | null;
}

export interface InstantlyLeadRecord {
  id: string;
  email?: string;
  campaign?: string | null;
  status?: number | null;
  interest_status?: number | null;
}

export function isInstantlyConfigured(): boolean {
  const key = process.env.INSTANTLY_API_KEY?.trim() || "";
  return key.length > 10;
}

function getInstantlyApiKey(): string {
  const key = process.env.INSTANTLY_API_KEY?.trim() || "";
  if (!key) {
    throw new Error("INSTANTLY_API_KEY is not configured on the server.");
  }
  return key;
}

async function instantlyRequest<T = any>(
  path: string,
  init: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const apiKey = getInstantlyApiKey();
  const method = init.method || "GET";
  const url = `${INSTANTLY_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(init.timeoutMs ?? 12_000),
      });

      if (res.status === 429 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        const safeText = text.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]").slice(0, 220);
        throw new Error(`Instantly API v2 error (${res.status}): ${safeText || res.statusText}`);
      }

      const raw = await res.text();
      if (!raw) return {} as T;
      return JSON.parse(raw) as T;
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === 0 && /timeout|network|fetch/i.test(lastError.message)) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      break;
    }
  }

  throw lastError || new Error("Instantly API v2 request failed.");
}

export async function listInstantlyAccounts(limit = 50): Promise<InstantlyAccount[]> {
  const data = await instantlyRequest<{ items?: InstantlyAccount[] }>(`/accounts?limit=${limit}`);
  return Array.isArray(data?.items) ? data.items : [];
}

export async function listInstantlyCampaigns(limit = 50): Promise<InstantlyCampaign[]> {
  const data = await instantlyRequest<{ items?: InstantlyCampaign[] }>(`/campaigns?limit=${limit}`);
  return Array.isArray(data?.items) ? data.items : [];
}

export async function getInstantlyCampaignAnalytics(
  campaignId?: string
): Promise<InstantlyCampaignAnalytics[]> {
  const qs = campaignId ? `?id=${encodeURIComponent(campaignId)}` : "";
  const data = await instantlyRequest<InstantlyCampaignAnalytics[] | { items?: InstantlyCampaignAnalytics[] }>(
    `/campaigns/analytics${qs}`
  );
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

export async function createInstantlyCampaign(input: {
  name: string;
  dailyLimit?: number;
  emailList?: string[];
}): Promise<InstantlyCampaign> {
  // Instantly v2 requires a campaign_schedule on creation
  const payload: Record<string, unknown> = {
    name: input.name,
    daily_limit: input.dailyLimit ?? 30,
    stop_on_reply: true,
    stop_on_auto_reply: true,
    text_only: false,
    campaign_schedule: {
      schedules: [
        {
          name: "Business Days US",
          timing: { from: "08:30", to: "17:30" },
          days: { "1": true, "2": true, "3": true, "4": true, "5": true },
          timezone: "America/Chicago",
        },
      ],
    },
  };
  if (input.emailList && input.emailList.length > 0) {
    payload.email_list = input.emailList;
  }
  return instantlyRequest<InstantlyCampaign>("/campaigns", {
    method: "POST",
    body: payload,
  });
}

export async function setInstantlyCampaignState(
  campaignId: string,
  state: "activate" | "pause"
): Promise<void> {
  await instantlyRequest(`/campaigns/${encodeURIComponent(campaignId)}/${state}`, {
    method: "POST",
    body: {},
  });
}

export async function addLeadToInstantlyCampaign(input: {
  campaignId: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  companyName?: string | null;
  website?: string | null;
  phone?: string | null;
  customVariables?: Record<string, string | number | boolean>;
}): Promise<InstantlyLeadRecord> {
  return instantlyRequest<InstantlyLeadRecord>("/leads", {
    method: "POST",
    body: {
      campaign: input.campaignId,
      email: input.email.trim().toLowerCase(),
      first_name: input.firstName || undefined,
      last_name: input.lastName || undefined,
      company_name: input.companyName || undefined,
      website: input.website || undefined,
      phone: input.phone || undefined,
      skip_if_in_workspace: false,
      skip_if_in_campaign: true,
      custom_variables: input.customVariables || undefined,
    },
  });
}

export async function findInstantlyLeadsByEmail(
  email: string,
  campaignId?: string
): Promise<InstantlyLeadRecord[]> {
  const data = await instantlyRequest<{ items?: InstantlyLeadRecord[] }>("/leads/list", {
    method: "POST",
    body: {
      search: email.trim().toLowerCase(),
      ...(campaignId ? { campaign: campaignId } : {}),
      limit: 20,
    },
  });
  return Array.isArray(data?.items) ? data.items : [];
}

/**
 * Stops/pauses a lead inside Instantly so no further automated steps fire after reply,
 * Calendly booking, or DNC request.
 */
export async function pauseOrRemoveInstantlyLead(input: {
  instantlyLeadId?: string | null;
  campaignId?: string | null;
  email: string;
  reason?: "replied" | "booked" | "dnc" | "manual";
}): Promise<boolean> {
  const normalizedEmail = input.email.trim().toLowerCase();
  let leadId = input.instantlyLeadId || null;

  if (!leadId) {
    try {
      const matches = await findInstantlyLeadsByEmail(normalizedEmail, input.campaignId || undefined);
      const exact = matches.find((m) => (m.email || "").toLowerCase() === normalizedEmail) || matches[0];
      leadId = exact?.id || null;
    } catch {
      leadId = null;
    }
  }

  let stopped = false;

  // 1. Update interest status when applicable so Instantly stops auto-sending
  if (input.reason === "dnc") {
    try {
      await instantlyRequest("/leads/update-interest-status", {
        method: "POST",
        body: {
          lead_email: normalizedEmail,
          interest_value: -1, // Not Interested / Do Not Contact
          ...(input.campaignId ? { campaign_id: input.campaignId } : {}),
        },
      });
      stopped = true;
    } catch {
      // fallback to delete below
    }
  } else if (input.reason === "booked") {
    try {
      await instantlyRequest("/leads/update-interest-status", {
        method: "POST",
        body: {
          lead_email: normalizedEmail,
          interest_value: 2, // Meeting Booked / Won
          ...(input.campaignId ? { campaign_id: input.campaignId } : {}),
        },
      });
    } catch {
      // non-fatal
    }
  }

  // 2. Delete from active campaign sequence when we have the lead UUID so future follow-ups cannot fire
  if (leadId) {
    try {
      await instantlyRequest(`/leads/${encodeURIComponent(leadId)}`, {
        method: "DELETE",
      });
      stopped = true;
    } catch {
      // Fallback: try PATCH status paused if delete restricted
      try {
        await instantlyRequest(`/leads/${encodeURIComponent(leadId)}`, {
          method: "PATCH",
          body: { status: 3 },
        });
        stopped = true;
      } catch {
        // non-fatal
      }
    }
  }

  return stopped;
}

export async function addEmailOrDomainToInstantlyBlocklist(value: string): Promise<boolean> {
  try {
    await instantlyRequest("/block-lists-entries", {
      method: "POST",
      body: { bl_value: value.trim().toLowerCase() },
    });
    return true;
  } catch {
    return false;
  }
}

export async function listInstantlyEmails(opts: {
  campaignId?: string;
  emailType?: "received" | "sent" | "all";
  limit?: number;
} = {}): Promise<InstantlyEmailRecord[]> {
  const params = new URLSearchParams();
  params.set("limit", String(Math.min(Math.max(opts.limit ?? 40, 1), 100)));
  if (opts.campaignId) params.set("campaign_id", opts.campaignId);
  if (opts.emailType === "received") params.set("email_type", "received");
  if (opts.emailType === "sent") params.set("email_type", "sent");

  const data = await instantlyRequest<{ items?: InstantlyEmailRecord[] }>(
    `/emails?${params.toString()}`
  );
  return Array.isArray(data?.items) ? data.items : [];
}

export async function replyToInstantlyEmail(input: {
  replyToUuid: string;
  eaccount: string;
  subject: string;
  bodyText: string;
}): Promise<{ id?: string }> {
  const html = input.bodyText
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `<p>${line.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>` : "<br/>"))
    .join("");
  return instantlyRequest<{ id?: string }>("/emails/reply", {
    method: "POST",
    body: {
      reply_to_uuid: input.replyToUuid,
      eaccount: input.eaccount,
      subject: input.subject.startsWith("Re:") ? input.subject : `Re: ${input.subject}`,
      body: {
        text: input.bodyText,
        html,
      },
    },
  });
}
