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

/**
 * Verifies a single prospect email using MillionVerifier v3 API.
 * If MILLIONVERIFIER_API_KEY is not configured yet, returns `{ checked: false, deliverable: true }`
 * so local/existing workflows are not blocked until the user activates the key.
 * When configured, only `"ok"` (or explicit `"catch_all"` if allowed) passes, keeping bounce rates <2%.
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
      free?: boolean;
      role?: boolean;
    };
    const result = String(data?.result || "unknown").toLowerCase();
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
