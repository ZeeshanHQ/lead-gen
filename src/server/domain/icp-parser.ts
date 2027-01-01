import type { LeadGate } from "./gate";

export interface ParsedIcpSpec {
  keywords: string[];
  negativeKeywords: string[];
  states: string[];
  cities: string[];
  subNiche: string;
  businessType: "both" | "residential" | "commercial";
  minEmployees: number | null;
  maxEmployees: number | null;
  minDoors: number | null;
  targetTitles: string[];
  minScore: number;
  gate: Partial<LeadGate>;
  preferredGate: Partial<LeadGate>;
  customMustHaves: string[];
  preferredCustom: string[];
  parserSource: "gemini" | "deterministic";
  summary: string;
}

const US_STATE_NAME_TO_ABBR: Record<string, string> = {
  alabama: "AL",
  alaska: "AK",
  arizona: "AZ",
  arkansas: "AR",
  california: "CA",
  colorado: "CO",
  connecticut: "CT",
  delaware: "DE",
  florida: "FL",
  georgia: "GA",
  hawaii: "HI",
  idaho: "ID",
  illinois: "IL",
  indiana: "IN",
  iowa: "IA",
  kansas: "KS",
  kentucky: "KY",
  louisiana: "LA",
  maine: "ME",
  maryland: "MD",
  massachusetts: "MA",
  michigan: "MI",
  minnesota: "MN",
  mississippi: "MS",
  missouri: "MO",
  montana: "MT",
  nebraska: "NE",
  nevada: "NV",
  "new hampshire": "NH",
  "new jersey": "NJ",
  "new mexico": "NM",
  "new york": "NY",
  "north carolina": "NC",
  "north dakota": "ND",
  ohio: "OH",
  oklahoma: "OK",
  oregon: "OR",
  pennsylvania: "PA",
  "rhode island": "RI",
  "south carolina": "SC",
  "south dakota": "SD",
  tennessee: "TN",
  texas: "TX",
  utah: "UT",
  vermont: "VT",
  virginia: "VA",
  washington: "WA",
  "west virginia": "WV",
  wisconsin: "WI",
  wyoming: "WY",
};

const VALID_STATE_ABBRS = new Set(Object.values(US_STATE_NAME_TO_ABBR));

function cleanPhraseList(items: unknown, maxItems = 12): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const cleaned = raw
      .replace(/^[-*•\d.)\s]+/, "")
      .replace(/[.!?]+$/, "")
      .trim();
    if (cleaned.length < 2 || cleaned.length > 60) continue;
    const low = cleaned.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function deterministicParseIcpBrief(brief: string): ParsedIcpSpec {
  const lower = brief.toLowerCase();

  // 1. Geography extraction
  const statesSet = new Set<string>();
  for (const [fullName, abbr] of Object.entries(US_STATE_NAME_TO_ABBR)) {
    if (new RegExp(`\\b${fullName}\\b`, "i").test(lower)) {
      statesSet.add(abbr);
    }
  }
  const abbrMatches = brief.match(/\b([A-Z]{2})\b/g) || [];
  for (const ab of abbrMatches) {
    if (VALID_STATE_ABBRS.has(ab) && ab !== "IN" && ab !== "OR" && ab !== "US" && ab !== "OK") {
      statesSet.add(ab);
    }
  }
  const states = statesSet.size > 0 ? Array.from(statesSet) : ["TX"];

  // 2. Business type polarity
  const hasRes = /\bresidential\b/i.test(lower);
  const hasCom = /\bcommercial\b/i.test(lower);
  const businessType: "both" | "residential" | "commercial" =
    hasRes && !hasCom ? "residential" : hasCom && !hasRes ? "commercial" : "both";

  // 3. Minimum team size / employees & listings / doors
  let minEmployees: number | null = null;
  const teamMatch =
    lower.match(/(?:minimum|at\s+least|min|>=)\s*(\d{1,3})\s*(?:\+?\s*)?(?:team\s+members?|employees?|staff|agents?|realtors?|techs?|technicians?|brokers?)/i) ||
    lower.match(/(\d{1,3})\+\s*(?:team\s+members?|employees?|staff|agents?|realtors?|techs?)/i);
  if (teamMatch?.[1]) {
    const n = parseInt(teamMatch[1], 10);
    if (n >= 1 && n <= 500) minEmployees = n;
  }

  let minDoors: number | null = null;
  const doorsMatch =
    lower.match(/(?:minimum|at\s+least|min|>=)\s*(\d{1,4})\s*(?:\+?\s*)?(?:active\s+)?(?:property\s+)?(?:listings?|doors?|units?|properties)/i) ||
    lower.match(/(\d{1,4})\+\s*(?:active\s+)?(?:listings?|doors?|units?)/i);
  if (doorsMatch?.[1]) {
    const n = parseInt(doorsMatch[1], 10);
    if (n >= 1 && n <= 5000) minDoors = n;
  }

  // 4. Industry / Keywords extraction from lines like "Industry: ..." or "Business type: ..." or core text
  const keywords: string[] = [];
  const industryMatch = brief.match(/Industry\s*:\s*([^\n\r]+)/i);
  if (industryMatch?.[1]) {
    keywords.push(industryMatch[1].trim());
  }
  const btypeMatch = brief.match(/Business\s+type\s*:\s*([^\n\r]+)/i);
  if (btypeMatch?.[1]) {
    for (const part of btypeMatch[1].split(/\bor\b|,|\//i)) {
      const clean = part.trim();
      if (clean.length >= 4 && clean.length <= 48) keywords.push(clean);
    }
  }
  if (keywords.length === 0) {
    // Extract concise noun phrases from headline or first sentence
    const firstLine = brief.split(/\r?\n/).find((l) => l.trim().length >= 4) || "";
    const cleanedFirst = firstLine.replace(/^#+\s*/, "").replace(/ideal customer profile\s*\(icp\)\s*[-–—:]?/i, "").trim();
    if (cleanedFirst.length >= 4 && cleanedFirst.length <= 50) {
      keywords.push(cleanedFirst);
    }
  }

  // 5. Exclusions extraction into short clean filter tokens (never full sentences)
  const negativeKeywords: string[] = [
    "web design",
    "digital marketing agency",
    "seo agency",
    "directory",
  ];
  if (/\bsolo\s+agents?\b/i.test(lower)) negativeKeywords.push("solo agent", "individual agent");
  if (/\bclosed\s+brokerages?\b|\binactive\b/i.test(lower)) negativeKeywords.push("permanently closed");
  if (/\breal\s+estate\s+school\b/i.test(lower)) negativeKeywords.push("real estate school");

  // 6. Decision maker titles
  const targetTitles: string[] = [];
  for (const cand of [
    "Broker Owner",
    "Managing Broker",
    "Principal Broker",
    "Owner",
    "Founder",
    "President",
    "Managing Partner",
    "General Manager",
    "Director",
  ]) {
    if (lower.includes(cand.toLowerCase()) || (cand === "Broker Owner" && /\bbroker\/owner\b/i.test(lower))) {
      targetTitles.push(cand);
    }
  }

  // 7. Gate vs Preferred Signals
  const gate: Partial<LeadGate> = {
    requireWebsite: /\b(?:official\s+(?:company\s+)?website|functional\s+website|must\s+have\s+.*website)\b/i.test(lower) || true,
    requirePhone: /\b(?:verified\s+.*phone|visible\s+business\s+phone|phone\s+number)\b/i.test(lower) || true,
    requireLocation: /\b(?:location|office\s+location|address|united\s+states|texas)\b/i.test(lower),
    requireDecisionMaker: /\b(?:must\s+be\s+identifiable|broker\/owner\s+must\s+be|no\s+identifiable\s+broker|decision-maker\s+must)\b/i.test(lower),
    requireEmail: /\b(?:verified\s+business\s+email\s+must|must\s+have\s+email)\b/i.test(lower),
    requireDirectPhone: false,
    requireBleedingAds: false,
    requireHighValueProperty: false,
  };

  const preferredGate: Partial<LeadGate> = {
    requireDecisionMaker: !gate.requireDecisionMaker && /\b(?:broker|owner|founder|decision)\b/i.test(lower),
    requireEmail: !gate.requireEmail && /\b(?:verified\s+business\s+email|broker's\s+direct\s+email|email)\b/i.test(lower),
    requireDirectPhone: /\b(?:direct\s+broker\/owner\s+phone|direct\s+phone|mobile)\b/i.test(lower),
    requireBleedingAds: /\b(?:google\s+ads|meta\s+ads|prefer\s+.*ads)\b/i.test(lower),
  };

  const customMustHaves: string[] = [];
  const preferredCustom: string[] = [];
  if (minDoors && minDoors >= 5) {
    preferredCustom.push(`${minDoors}+ Active Listings`);
  }
  if (/\bcontact\s+forms?|lead[- ]generation\s+forms?|buyer\s+inquiry\b/i.test(lower)) {
    preferredCustom.push("Website Lead Form");
  }

  return {
    keywords: cleanPhraseList(keywords, 8),
    negativeKeywords: cleanPhraseList(negativeKeywords, 14),
    states,
    cities: [],
    subNiche: keywords[0] || "",
    businessType,
    minEmployees,
    maxEmployees: null,
    minDoors,
    targetTitles: targetTitles.length > 0 ? targetTitles : ["Owner", "Founder", "Managing Partner"],
    minScore: 75,
    gate,
    preferredGate,
    customMustHaves,
    preferredCustom,
    parserSource: "deterministic",
    summary: `Parsed ICP dynamically (${states.join(", ")}${minEmployees ? `, ${minEmployees}+ team` : ""}${minDoors ? `, ${minDoors}+ listings/doors` : ""}).`,
  };
}

export async function parseIcpBrief(briefRaw: string): Promise<ParsedIcpSpec> {
  const brief = briefRaw.trim();
  if (!brief) {
    throw new Error("Please paste or write an ICP description first.");
  }

  const fallback = deterministicParseIcpBrief(brief);
  const apiKey = (process.env.LLM_API_KEY || "").trim();
  const provider = (process.env.LLM_PROVIDER || "").toLowerCase();

  if (!apiKey || (provider && provider !== "gemini" && !apiKey.startsWith("AIza"))) {
    return fallback;
  }

  const systemInstruction = `Convert any Ideal Customer Profile (ICP) brief written by a user into strict JSON search & qualification settings for a B2B lead finder.
Rules:
- Never hardcode assumptions from other industries; extract ONLY what the user's text specifies.
- keywords: 3 to 6 concise, web-searchable phrases (2-5 words each, e.g., "residential real estate brokerage", "independent real estate agency"). Never full sentences.
- negativeKeywords: short 1-3 word exclusion tokens (e.g., "solo agent", "individual agent", "web design", "seo agency", "real estate school"). Never full sentences!
- states: array of 2-letter US state abbreviations mentioned (if US without specific state, default ["TX"] or prioritized state).
- cities: specific city names mentioned (empty array if none).
- subNiche: concise 2-5 word label summarizing this ICP vertical.
- businessType: "residential", "commercial", or "both".
- minEmployees / maxEmployees: integers or null (e.g., "minimum 5 team members" -> minEmployees: 5).
- minDoors: integer or null for listings/units/properties minimum if specified (e.g., "10 active listings" -> minDoors: 10).
- targetTitles: decision maker titles mentioned.
- minScore: integer 60-85 matching strictness of the brief (high quality -> 75 or 80).
- gate: booleans ONLY for strict mandatory exclusions (requirePhone, requireWebsite, requireLocation, requireDecisionMaker, requireEmail, requireDirectPhone, requireBleedingAds, requireHighValueProperty). Note: mark "preferred" items in preferredGate, NOT hard gate, so good leads are not overly dropped when an email isn't public on the site.
- preferredGate: booleans for "prefer" signals (google ads / meta ads -> requireBleedingAds: true, direct phone -> requireDirectPhone: true, broker email -> requireEmail: true).
- preferredCustom: short labels for preferred website checks like "Lead Form" or "10+ Active Listings".
Return ONLY valid JSON.`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [{ text: `${systemInstruction}\n\nUSER ICP BRIEF:\n${brief.slice(0, 6000)}` }],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
          },
        }),
        signal: AbortSignal.timeout(9000),
      }
    );

    if (!res.ok) return fallback;
    const data = (await res.json()) as any;
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText || typeof rawText !== "string") return fallback;

    const parsed = JSON.parse(rawText);
    const statesClean = cleanPhraseList(parsed.states, 10)
      .map((s) => s.toUpperCase())
      .filter((s) => VALID_STATE_ABBRS.has(s));

    const gateIn = (parsed.gate && typeof parsed.gate === "object" ? parsed.gate : {}) as Record<string, any>;
    const prefIn = (parsed.preferredGate && typeof parsed.preferredGate === "object" ? parsed.preferredGate : {}) as Record<string, any>;

    const keywords = cleanPhraseList(parsed.keywords, 8);
    const negativeKeywords = cleanPhraseList(parsed.negativeKeywords, 15);
    const targetTitles = cleanPhraseList(parsed.targetTitles, 12);

    return {
      keywords: keywords.length > 0 ? keywords : fallback.keywords,
      negativeKeywords: negativeKeywords.length > 0 ? negativeKeywords : fallback.negativeKeywords,
      states: statesClean.length > 0 ? statesClean : fallback.states,
      cities: cleanPhraseList(parsed.cities, 12),
      subNiche:
        typeof parsed.subNiche === "string" && parsed.subNiche.trim()
          ? parsed.subNiche.trim().slice(0, 60)
          : fallback.subNiche,
      businessType:
        parsed.businessType === "residential" || parsed.businessType === "commercial" || parsed.businessType === "both"
          ? parsed.businessType
          : fallback.businessType,
      minEmployees:
        typeof parsed.minEmployees === "number" && parsed.minEmployees >= 1
          ? Math.round(parsed.minEmployees)
          : fallback.minEmployees,
      maxEmployees:
        typeof parsed.maxEmployees === "number" && parsed.maxEmployees >= 1
          ? Math.round(parsed.maxEmployees)
          : fallback.maxEmployees,
      minDoors:
        typeof parsed.minDoors === "number" && parsed.minDoors >= 1
          ? Math.round(parsed.minDoors)
          : fallback.minDoors,
      targetTitles: targetTitles.length > 0 ? targetTitles : fallback.targetTitles,
      minScore:
        typeof parsed.minScore === "number" && parsed.minScore >= 40 && parsed.minScore <= 95
          ? Math.round(parsed.minScore)
          : fallback.minScore,
      gate: {
        requirePhone: gateIn.requirePhone !== false,
        requireWebsite: gateIn.requireWebsite !== false,
        requireLocation: Boolean(gateIn.requireLocation ?? fallback.gate.requireLocation),
        requireDecisionMaker: Boolean(gateIn.requireDecisionMaker),
        requireEmail: Boolean(gateIn.requireEmail),
        requireDirectPhone: Boolean(gateIn.requireDirectPhone),
        requireBleedingAds: Boolean(gateIn.requireBleedingAds),
        requireHighValueProperty: Boolean(gateIn.requireHighValueProperty),
      },
      preferredGate: {
        requireDecisionMaker: Boolean(prefIn.requireDecisionMaker ?? fallback.preferredGate.requireDecisionMaker),
        requireEmail: Boolean(prefIn.requireEmail ?? fallback.preferredGate.requireEmail),
        requireDirectPhone: Boolean(prefIn.requireDirectPhone ?? fallback.preferredGate.requireDirectPhone),
        requireBleedingAds: Boolean(prefIn.requireBleedingAds ?? fallback.preferredGate.requireBleedingAds),
        requireHighValueProperty: Boolean(prefIn.requireHighValueProperty),
      },
      customMustHaves: cleanPhraseList(parsed.customMustHaves, 6),
      preferredCustom: cleanPhraseList(parsed.preferredCustom, 6),
      parserSource: "gemini",
      summary: `AI-configured from your ICP brief (${(statesClean.length > 0 ? statesClean : fallback.states).join(", ")}${
        parsed.minEmployees || fallback.minEmployees ? `, ${parsed.minEmployees ?? fallback.minEmployees}+ team` : ""
      }${parsed.minDoors || fallback.minDoors ? `, ${parsed.minDoors ?? fallback.minDoors}+ listings` : ""}).`,
    };
  } catch {
    return fallback;
  }
}
