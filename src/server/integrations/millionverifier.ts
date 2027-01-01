import "server-only";

export interface EmailVerificationResult {
  checked: boolean;
  deliverable: boolean;
  result: string;
  quality?: string;
}

export function isMillionVerifierConfigured(): boolean {
  const key = process.env.MILLIONVERIFIER_API_KEY?.trim() || "";
  return key.length > 5;
}

export async function getMillionVerifierCredits(): Promise<{
  configured: boolean;
  credits: number | null;
  error?: string;
}> {
  const apiKey = process.env.MILLIONVERIFIER_API_KEY?.trim() || "";
  if (!apiKey || apiKey.length <= 5) {
    return { configured: false, credits: null };
  }
  try {
    const res = await fetch(
      `https://api.millionverifier.com/api/v3/credits?api=${encodeURIComponent(apiKey)}`,
      { method: "GET", cache: "no-store", signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) {
      return { configured: true, credits: null, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { credits?: number; bulk_credits?: number; error?: string };
    if (data?.error) {
      return { configured: true, credits: null, error: String(data.error) };
    }
    return {
      configured: true,
      credits: typeof data?.credits === "number" ? data.credits : null,
    };
  } catch {
    return { configured: true, credits: null, error: "Lookup timed out" };
  }
}

/**
 * Verifies a single prospect email using MillionVerifier v3 API.
 * If MILLIONVERIFIER_API_KEY is unset OR credits are exhausted (`error` / missing `result`),
 * returns `{ checked: false, deliverable: true }` so lead enrollment is never silently blocked.
 * When active with credits, only `"ok"` (or explicit `"catch_all"` if allowed) passes (<2% bounce).
 */
export async function verifyEmailDeliverability(
  email: string,
  opts: { allowCatchAll?: boolean } = {}
): Promise<EmailVerificationResult> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    return { checked: true, deliverable: false, result: "invalid_syntax" };
  }

  const apiKey = process.env.MILLIONVERIFIER_API_KEY?.trim() || "";
  if (!apiKey) {
    return { checked: false, deliverable: true, result: "unverified_key_missing" };
  }

  try {
    const url = `https://api.millionverifier.com/api/v3/?api=${encodeURIComponent(
      apiKey
    )}&email=${encodeURIComponent(cleanEmail)}&timeout=10`;
    const res = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(11_000),
    });

    if (!res.ok) {
      return { checked: false, deliverable: true, result: `http_${res.status}` };
    }

    const data = (await res.json()) as {
      result?: string;
      quality?: string;
      error?: string;
      free?: boolean;
      role?: boolean;
    };
    if (data?.error || !data?.result) {
      return {
        checked: false,
        deliverable: true,
        result: data?.error ? `skipped: ${String(data.error)}` : "unverified_empty_result",
      };
    }

    const result = String(data.result).toLowerCase();
    const deliverable =
      result === "ok" || (Boolean(opts.allowCatchAll) && result === "catch_all");

    return {
      checked: true,
      deliverable,
      result,
      quality: data?.quality,
    };
  } catch {
    return { checked: false, deliverable: true, result: "timeout_skipped" };
  }
}
