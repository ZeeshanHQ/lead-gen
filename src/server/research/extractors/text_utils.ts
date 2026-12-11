import * as cheerio from "cheerio";
import { normalizeUsPhone } from "@/server/domain/normalize";

/**
 * Extracts a compact sentence or sentence fragment (30 to 220 chars)
 * containing the target regex or pattern.
 */
export function extractSnippet(text: string, pattern: RegExp, maxLength = 220): string | null {
  const match = pattern.exec(text);
  if (!match) return null;

  const matchIdx = match.index;
  // Look back up to 60 chars for sentence boundary or space
  let startIdx = Math.max(0, matchIdx - 60);
  while (startIdx > 0 && !/[.!?\n]/.test(text[startIdx]!)) {
    startIdx--;
  }
  if (startIdx > 0) startIdx++; // Skip punctuation

  // Look forward up to maxLength
  let endIdx = Math.min(text.length, startIdx + maxLength);
  while (endIdx < text.length && !/[.!?\n]/.test(text[endIdx]!) && endIdx < startIdx + maxLength + 40) {
    endIdx++;
  }
  if (endIdx < text.length && /[.!?]/.test(text[endIdx]!)) {
    endIdx++; // Include terminal period
  }

  const snippet = text.slice(startIdx, endIdx).replace(/\s+/g, " ").trim();
  return snippet.length >= 15 ? snippet : null;
}

/**
 * Extracts all schema.org JSON-LD objects from an HTML document.
 */
export function extractJsonLd(html: string): any[] {
  const $ = cheerio.load(html);
  const results: any[] = [];

  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const content = $(el).contents().text();
      if (!content) return;
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) {
        results.push(...parsed);
      } else if (parsed && typeof parsed === "object") {
        if (Array.isArray(parsed["@graph"])) {
          results.push(...parsed["@graph"]);
        } else {
          results.push(parsed);
        }
      }
    } catch {
      // ignore invalid json-ld
    }
  });

  return results;
}

/**
 * Finds all phone numbers in HTML (from tel: links or text).
 */
export function extractPhonesFromHtml(html: string): string[] {
  const $ = cheerio.load(html);
  const scoredPhones = new Map<string, number>();
  const recordPhone = (display: string, score: number) => {
    const existing = scoredPhones.get(display);
    if (existing === undefined || score > existing) {
      scoredPhones.set(display, score);
    }
  };
  const isTollFree = (display: string) => /^\(?8(?:00|88|77|66|55|44|33)\)?/.test(display);

  // Check tel: links
  $('a[href^="tel:"]').each((_, el) => {
    const raw = $(el).attr("href")?.replace(/^tel:/i, "") || "";
    const context = `${$(el).text()} ${$(el).parent().text()}`.slice(0, 160);
    if (/\b(fax|facsimile|f\s*:)\b/i.test(context)) return;
    const norm = normalizeUsPhone(raw);
    if (!norm) return;
    const directBoost = /\b(cell|mobile|direct|owner|broker|text|sms)\b/i.test(context) ? 30 : 0;
    const baseScore = isTollFree(norm.display) ? 40 : 90;
    recordPhone(norm.display, baseScore + directBoost);
  });

  // Regex scan body text while rejecting fax / MLS / license numbers
  const text = $("body").text();
  const phoneRegex = /(?:\+?1[-.\s]?)?\(?([2-9][0-8][0-9])\)?[-.\s]?([2-9][0-9]{2})[-.\s]?([0-9]{4})/g;
  let m;
  while ((m = phoneRegex.exec(text)) !== null) {
    const startIdx = Math.max(0, m.index - 28);
    const prefix = text.slice(startIdx, m.index);
    if (/\b(fax|facsimile|f\s*:|mls\s*#?|lic(?:ense)?\s*#?|dre\s*#?|bre\s*#?|parcel|tax\s*id)\s*[-:#]?\s*$/i.test(prefix)) {
      continue;
    }
    const norm = normalizeUsPhone(m[0]);
    if (!norm) continue;
    const surrounding = text.slice(startIdx, Math.min(text.length, m.index + m[0].length + 40));
    const directBoost = /\b(cell|mobile|direct|owner|broker|call|phone|tel|office)\b/i.test(surrounding) ? 15 : 0;
    const baseScore = isTollFree(norm.display) ? 20 : 65;
    recordPhone(norm.display, baseScore + directBoost);
  }

  return Array.from(scoredPhones.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([phone]) => phone);
}

/**
 * Finds all email addresses in HTML (from mailto: links or text).
 */
function decodeCfEmail(hex: string): string | null {
  try {
    const clean = hex.trim().replace(/^#/, "");
    if (clean.length < 4 || clean.length % 2 !== 0) return null;
    const key = parseInt(clean.slice(0, 2), 16);
    if (Number.isNaN(key)) return null;
    let out = "";
    for (let i = 2; i < clean.length; i += 2) {
      const byte = parseInt(clean.slice(i, i + 2), 16);
      if (Number.isNaN(byte)) return null;
      out += String.fromCharCode(byte ^ key);
    }
    return out.includes("@") ? out.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

function isUsableEmail(candidate: string): boolean {
  const e = candidate.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,12}$/.test(e)) return false;
  if (
    /\.(png|jpe?g|gif|svg|webp|ico|css|js|woff2?|pdf|mp4)$/.test(e) ||
    e.includes("sentry") ||
    e.includes("wixpress") ||
    e.includes("example.com") ||
    e.includes("example.org") ||
    e.includes("domain.com") ||
    e.includes("yoursite.com") ||
    e.includes("email.com") ||
    /^(example|your|name|user|test|noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|abuse|wordpress)@/i.test(e)
  ) {
    return false;
  }
  return true;
}

export function extractEmailsFromHtml(html: string): string[] {
  const $ = cheerio.load(html);
  const emails = new Set<string>();

  // mailto:
  $('a[href^="mailto:"]').each((_, el) => {
    const raw = $(el).attr("href")?.replace(/^mailto:/i, "").split("?")[0] || "";
    let clean = raw.trim().toLowerCase();
    try { clean = decodeURIComponent(clean); } catch {}
    if (isUsableEmail(clean)) {
      emails.add(clean);
    }
  });

  // Cloudflare obfuscated emails (data-cfemail / /cdn-cgi/l/email-protection#...)
  $("[data-cfemail]").each((_, el) => {
    const hex = $(el).attr("data-cfemail") || "";
    const decoded = decodeCfEmail(hex);
    if (decoded && isUsableEmail(decoded)) emails.add(decoded);
  });
  $('a[href*="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    const href = $(el).attr("href") || "";
    const hex = href.split("#")[1] || "";
    const decoded = decodeCfEmail(hex);
    if (decoded && isUsableEmail(decoded)) emails.add(decoded);
  });

  // JSON-LD email fields
  try {
    const jsonLds = extractJsonLd(html);
    for (const item of jsonLds) {
      if (typeof item?.email === "string") {
        const clean = item.email.replace(/^mailto:/i, "").trim().toLowerCase();
        if (isUsableEmail(clean)) emails.add(clean);
      }
      if (typeof item?.contactPoint?.email === "string") {
        const clean = item.contactPoint.email.replace(/^mailto:/i, "").trim().toLowerCase();
        if (isUsableEmail(clean)) emails.add(clean);
      }
    }
  } catch {
    // non-blocking
  }

  // text scan
  const text = $("body").text();
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  let m;
  while ((m = emailRegex.exec(text)) !== null) {
    const candidate = m[0].toLowerCase();
    if (isUsableEmail(candidate)) {
      emails.add(candidate);
    }
  }

  return Array.from(emails);
}
