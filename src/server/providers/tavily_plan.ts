/**
 * Batch-friendly Tavily discovery. The adapter's `discover()` runs everything in
 * one go; this module splits discovery into an ordered plan of single queries so a
 * caller can pull "the next N leads" in small, time-boxed batches with live progress.
 *
 * Everything here is niche-agnostic: the owner's keywords drive the queries.
 */
import { isMarketingOrTechTarget } from "@/server/domain/gate";
import { normalizeUsPhone, normalizeWebsite } from "@/server/domain/normalize";
import type { DiscoveredCandidate } from "./types";
import { EXCLUDED_AGGREGATOR_DOMAINS, STATE_NAMES } from "./tavily_adapter";

export interface PlannedQuery {
  queryText: string;
  keyword: string;
  city: string;
  state: string;
}

const STATE_CITIES: Record<string, string[]> = {
  TX: [
    "Dallas", "Houston", "Austin", "San Antonio", "Fort Worth", "Plano", "El Paso", "Arlington",
    "Frisco", "McKinney", "Katy", "Sugar Land", "The Woodlands", "Round Rock", "Irving", "Garland",
    "Denton", "Lubbock", "Amarillo", "Corpus Christi", "Waco", "Tyler", "College Station", "New Braunfels",
    "Boerne", "Southlake", "Grapevine", "Keller", "Allen", "Richardson", "Carrollton", "League City",
    "Pearland", "Midland", "Abilene", "Killeen",
  ],
  FL: [
    "Tampa", "Orlando", "Miami", "Jacksonville", "Fort Lauderdale", "St. Petersburg", "Naples",
    "Sarasota", "West Palm Beach", "Boca Raton", "Coral Gables", "Fort Myers", "Clearwater",
    "Gainesville", "Tallahassee", "Lakeland", "Bradenton", "Winter Park",
  ],
  GA: [
    "Atlanta", "Marietta", "Savannah", "Alpharetta", "Augusta", "Roswell",
    "Sandy Springs", "Johns Creek", "Kennesaw", "Columbus", "Macon", "Athens", "Peachtree City", "Decatur",
  ],
  NC: [
    "Charlotte", "Raleigh", "Durham", "Greensboro", "Wilmington", "Cary",
    "Chapel Hill", "Winston-Salem", "Asheville", "Apex", "Huntersville", "Mooresville", "Fayetteville",
  ],
  OH: [
    "Columbus", "Cincinnati", "Cleveland", "Dayton", "Toledo", "Akron",
    "Dublin", "Westerville", "Mason", "Westlake", "Hudson", "Canton",
  ],
  AZ: [
    "Phoenix", "Tucson", "Mesa", "Scottsdale", "Chandler", "Gilbert",
    "Tempe", "Glendale", "Peoria", "Surprise", "Flagstaff", "Goodyear",
  ],
  CA: [
    "Los Angeles", "San Diego", "San Jose", "Sacramento", "Irvine", "Fresno",
    "San Francisco", "Pasadena", "Newport Beach", "Santa Monica", "Walnut Creek", "Bakersfield", "Riverside", "Roseville",
  ],
  IL: ["Chicago", "Naperville", "Aurora", "Rockford", "Peoria", "Evanston", "Oak Brook", "Schaumburg", "Joliet", "Wheaton"],
  CO: ["Denver", "Colorado Springs", "Aurora", "Fort Collins", "Boulder", "Littleton", "Lakewood", "Arvada", "Castle Rock", "Loveland"],
  PA: ["Philadelphia", "Pittsburgh", "Allentown", "Harrisburg", "Erie", "Wayne", "Lancaster", "King of Prussia", "West Chester", "Doylestown"],
  TN: ["Nashville", "Memphis", "Knoxville", "Chattanooga", "Franklin", "Brentwood", "Murfreesboro", "Clarksville", "Hendersonville", "Germantown"],
  VA: ["Virginia Beach", "Richmond", "Norfolk", "Arlington", "Chesapeake", "Alexandria", "McLean", "Reston", "Fairfax", "Charlottesville"],
  NY: ["New York", "Buffalo", "Rochester", "Albany", "Syracuse", "White Plains", "Brooklyn", "Garden City", "Saratoga Springs", "Ithaca"],
  WA: ["Seattle", "Tacoma", "Spokane", "Bellevue", "Vancouver", "Kirkland", "Redmond", "Bothell", "Olympia", "Bellingham"],
  NJ: ["Newark", "Jersey City", "Paterson", "Edison", "Trenton", "Hoboken", "Morristown", "Princeton", "Cherry Hill", "Red Bank"],
  MI: ["Detroit", "Grand Rapids", "Ann Arbor", "Lansing", "Troy", "Birmingham", "Royal Oak", "Kalamazoo", "Traverse City", "Novi"],
  NV: ["Las Vegas", "Henderson", "Reno", "North Las Vegas", "Summerlin", "Sparks", "Carson City"],
  UT: ["Salt Lake City", "Provo", "Ogden", "St. George", "Park City", "Moab", "Lehi", "Sandy", "Draper", "Bountiful"],
  SC: ["Charleston", "Columbia", "Greenville", "Myrtle Beach", "Hilton Head Island", "Mount Pleasant", "Spartanburg", "Bluffton", "Rock Hill"],
};

const STR_RESORT_CITIES: Record<string, string[]> = {
  TX: ["Galveston", "Fredericksburg", "New Braunfels", "Corpus Christi"],
  FL: ["Destin", "Kissimmee", "Sarasota", "Clearwater", "Key West", "Fort Myers", "Panama City Beach"],
  GA: ["Blue Ridge", "Savannah"],
  NC: ["Asheville", "Boone", "Outer Banks"],
  AZ: ["Sedona", "Flagstaff"],
  CA: ["Palm Springs", "Santa Barbara", "Newport Beach"],
  CO: ["Breckenridge", "Vail", "Aspen", "Steamboat Springs"],
  TN: ["Gatlinburg", "Pigeon Forge", "Sevierville"],
};

const CITY_TO_STATE: Record<string, string> = {};
for (const [st, cities] of Object.entries(STATE_CITIES)) {
  for (const c of cities) {
    CITY_TO_STATE[c.toLowerCase()] = st;
  }
}
for (const [st, cities] of Object.entries(STR_RESORT_CITIES)) {
  for (const c of cities) {
    CITY_TO_STATE[c.toLowerCase()] = st;
  }
}

const DEFAULT_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st}`,
  (kw, city, st) => `${kw} company official website phone number ${city} ${st}`,
  (kw, city, st) => `${kw} ${city} ${st} "contact us" OR "meet our team"`,
  (kw, city, st) => `${kw} ${city} ${st} "about us" OR "leadership" phone`,
  (kw, city, st) => `${kw} local business ${city} ${st} official website`,
  (kw, city, st) => `${kw} specialists office location ${city} ${st}`,
];

const STR_AIRBNB_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st} "property management" OR "owners"`,
  (kw, city, st) => `"vacation rental management" ${city} ${st} "properties" OR "homes" contact`,
  (kw, city, st) => `"short term rental management" ${city} ${st} "full service" OR "concierge" phone`,
  (kw, city, st) => `${kw} ${city} ${st} "owner services" OR "list your property" official website`,
  (kw, city, st) => `${kw} ${city} ${st} "24/7" OR "guest support" OR "concierge" contact us`,
  (kw, city, st) => `vacation home property management company ${city} ${st} "our team" OR "about us"`,
];

const ACTIVE_AIRBNB_HOST_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st} "book direct" OR "properties" phone`,
  (kw, city, st) => `"vacation rentals" ${city} ${st} "book direct" OR "reservations" contact`,
  (kw, city, st) => `${kw} ${city} ${st} "our properties" OR "featured rentals" OR "homes" phone`,
  (kw, city, st) => `"short term rentals" ${city} ${st} "guest" OR "concierge" OR "check-in" contact`,
  (kw, city, st) => `luxury vacation home rentals ${city} ${st} "contact us" phone number`,
  (kw, city, st) => `${kw} ${city} ${st} "airbnb" OR "vrbo" OR "vacation rental" official website`,
];

const CORPORATE_MTR_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st} "furnished" OR "corporate housing" phone`,
  (kw, city, st) => `"corporate housing" ${city} ${st} "contact us" OR "inquire" phone`,
  (kw, city, st) => `"furnished apartments" ${city} ${st} "extended stay" OR "relocation" contact`,
  (kw, city, st) => `${kw} ${city} ${st} "monthly rentals" OR "executive housing" OR "30+ days" phone`,
  (kw, city, st) => `corporate housing management company ${city} ${st} official website`,
];

const PRODUCT_MARKETING_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st} official website`,
  (kw, city, st) => `${kw} ${city} ${st} "contact" OR "about us"`,
  (kw, city, st) => `${kw} ${city} ${st} "founder" OR "team" OR "services"`,
  (kw, city, st) => `${kw} company ${city} ${st} website`,
  (kw, city, st) => `${kw} ${city} ${st} "email" OR "work with us" OR "contact us"`,
];

const COMMERCIAL_RE_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st} "commercial"`,
  (kw, city, st) => `${kw} commercial ${city} ${st} "our team" OR "brokers" OR "advisors" phone`,
  (kw, city, st) => `${kw} ${city} ${st} "commercial" "contact us" official website`,
  (kw, city, st) => `${kw} commercial services ${city} ${st} office phone number`,
  (kw, city, st) => `${kw} ${city} ${st} "tenant representation" OR "commercial leasing" OR "commercial property"`,
];

const RESIDENTIAL_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st} "homes for sale" OR "our agents"`,
  (kw, city, st) => `${kw} residential ${city} ${st} "meet our team" OR "about us" phone`,
  (kw, city, st) => `${kw} ${city} ${st} official website contact us phone`,
  (kw, city, st) => `${kw} ${city} ${st} "active listings" OR "featured listings" phone`,
  (kw, city, st) => `${kw} ${city} ${st} "our agents" OR "managing broker" OR "broker owner"`,
];

const HVAC_TEMPLATES: Array<(kw: string, city: string, stateName: string) => string> = [
  (kw, city, st) => `${kw} in ${city}, ${st}`,
  (kw, city, st) => `${kw} company official website phone number ${city} ${st}`,
  (kw, city, st) => `${kw} ${city} ${st} "heating and cooling" OR "air conditioning" "contact us"`,
  (kw, city, st) => `${kw} ${city} ${st} "about us" OR "our team" OR "owner" phone`,
  (kw, city, st) => `${kw} residential OR commercial contractor ${city} ${st} official website`,
];

/** Ordered, deterministic list of search queries for the owner's targeting. */
export function buildQueryPlan(input: {
  keywords: string[];
  states: string[];
  cities: string[];
  businessType?: "residential" | "commercial" | "both";
  subNiche?: string;
  negativeKeywords?: string[];
}): PlannedQuery[] {
  const customSubNicheClean = (input.subNiche || "").trim();
  const isStandardSubNiche = [
    "",
    "product_marketing",
    "property_management",
    "airbnb_str",
    "airbnb_str_concierge",
    "airbnb_str_vrm",
    "airbnb_active_hosts",
    "corporate_housing_mtr",
    "str_cohost_hospitality",
    "residential_real_estate",
    "residential_re",
    "commercial_real_estate",
    "commercial_re",
    "hvac_replacement",
    "hvac_emergency",
    "commercial_hvac",
  ].includes(customSubNicheClean.toLowerCase());

  const keywords = input.keywords.map((k) => k.trim()).filter(Boolean);
  if (!isStandardSubNiche && customSubNicheClean.length >= 2) {
    // Split multi-part custom sub-niches like "Digital Marketing Agency, Social Media Marketing & YouTube Channels"
    // into clean individual search terms so Tavily returns crisp, exact-match companies instead of noisy results.
    const subParts = customSubNicheClean
      .split(/[,;&|/]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);
    for (const part of subParts.reverse()) {
      if (!keywords.some((k) => k.toLowerCase() === part.toLowerCase())) {
        keywords.unshift(part);
      }
    }
  }

  const kwList = keywords.length > 0 ? keywords.slice(0, 8) : ["local business"];

  const states = (input.states.length > 0 ? input.states : ["TX"]).map((s) => s.trim().toUpperCase());
  const ownerCities = input.cities.map((c) => c.trim()).filter(Boolean);

  const places: Array<{ city: string; state: string }> = [];
  const seenPlace = new Set<string>();

  // 1. Prioritize owner-specified cities, accurately mapped to their true state
  for (const city of ownerCities) {
    const matchedState = CITY_TO_STATE[city.toLowerCase()] || states[0] || "TX";
    const key = `${city.toLowerCase()}|${matchedState}`;
    if (!seenPlace.has(key)) {
      seenPlace.add(key);
      places.push({ city, state: matchedState });
    }
  }

  // 2. Add major metro cities from targeted states (only include resort/tourist towns when targeting STR/Airbnb)
  const joinedKwEarly = kwList.join(" ").toLowerCase();
  const wantsResortTowns =
    /\b(airbnb|vrbo|vacation\s*rental|short[- ]term\s*rental|cabin|villa|beach\s*house)\b/i.test(
      `${joinedKwEarly} ${input.subNiche || ""}`
    );
  for (const st of states) {
    const baseCities = STATE_CITIES[st] ?? [];
    const stateCities = wantsResortTowns
      ? Array.from(new Set([...baseCities, ...(STR_RESORT_CITIES[st] ?? [])]))
      : baseCities.slice(0, 36);
    for (const city of stateCities) {
      const key = `${city.toLowerCase()}|${st}`;
      if (!seenPlace.has(key)) {
        seenPlace.add(key);
        places.push({ city, state: st });
      }
    }
    if (stateCities.length === 0) {
      const key = `|${st}`;
      if (!seenPlace.has(key)) {
        seenPlace.add(key);
        places.push({ city: "", state: st });
      }
    }
  }

  const joinedKw = kwList.join(" ").toLowerCase();
  const isActiveHostNiche =
    input.subNiche === "airbnb_active_hosts" ||
    /\b(book\s*direct|superhost|cabin\s*and\s*villa|beach\s*house\s*vacation)\b/i.test(joinedKw);
  const isCorporateMtrNiche =
    input.subNiche === "corporate_housing_mtr" ||
    /\b(corporate\s*housing|mid\s*term\s*rental|furnished\s*corporate|travel\s*nurse)\b/i.test(joinedKw);
  const isStrNiche =
    input.subNiche === "airbnb_str_concierge" ||
    input.subNiche === "airbnb_str_vrm" ||
    input.subNiche === "str_cohost_hospitality" ||
    /\b(airbnb|vrbo|vacation\s*rental|short[- ]term\s*rental|co-?host|serviced\s*apartment)\b/i.test(joinedKw);

  const isHvacNiche =
    (input.subNiche || "").toLowerCase().startsWith("hvac") ||
    input.subNiche === "commercial_hvac" ||
    /\b(hvac|air\s*conditioning|heating|furnace|heat\s*pump|ac\s*replacement|refrigeration|ductless)\b/i.test(joinedKw);

  const isRealEstateNiche =
    ["property_management", "residential_real_estate", "residential_re", "commercial_real_estate", "commercial_re"].includes(
      (input.subNiche || "").toLowerCase()
    ) ||
    /\b(real\s*estate|realtor|realty|property\s*management|brokerage)\b/i.test(joinedKw);

  const isProductMarketingOrCustom =
    (input.subNiche || "").toLowerCase() === "product_marketing" ||
    (!isActiveHostNiche && !isCorporateMtrNiche && !isStrNiche && !isHvacNiche && !isRealEstateNiche);

  const templates = isActiveHostNiche
    ? ACTIVE_AIRBNB_HOST_TEMPLATES
    : isCorporateMtrNiche
    ? CORPORATE_MTR_TEMPLATES
    : isStrNiche
    ? STR_AIRBNB_TEMPLATES
    : isHvacNiche
    ? HVAC_TEMPLATES
    : isProductMarketingOrCustom
    ? PRODUCT_MARKETING_TEMPLATES
    : input.businessType === "commercial" || input.subNiche === "commercial_re" || input.subNiche === "commercial_real_estate"
    ? COMMERCIAL_RE_TEMPLATES
    : input.businessType === "residential" || input.subNiche === "residential_re" || input.subNiche === "residential_real_estate"
    ? RESIDENTIAL_TEMPLATES
    : DEFAULT_TEMPLATES;

  const plan: PlannedQuery[] = [];
  for (const template of templates) {
    for (const kw of kwList) {
      for (const place of places) {
        const stateName = STATE_NAMES[place.state] || place.state;
        const where = place.city ? place.city : stateName;
        plan.push({
          queryText: template(kw, where, stateName).replace(/\s+/g, " ").trim(),
          keyword: kw,
          city: place.city,
          state: place.state,
        });
      }
    }
  }
  return plan;
}

const JUNK_PATH = /\/(blog|news|article|articles|post|posts|guide|guides|best|top|directory|category|categories|tag|tags|compare|comparison|review|reviews|answers|questions|forum|wiki|careers|jobs|sitemap|privacy-policy|terms-of-use|terms-of-service|cookie-policy|accessibility|404|iabs|information-about-brokerage-services|consumer-protection-notice)(\/|-|$|\.xml|\.pdf)/i;
const LISTICLE_TITLE =
  /\b(top|best)\s+\d+|\b\d+\s+(best|top)\b|^\s*(top|best)\b|\blist of\b|\bdirectory\b|\bnear me\b|\bcompar(e|ison)\b|\bvs\.?\s|\bhow (to|much)\b|\bcost of\b|\bguide\b|\bwhat is\b|\bwhat it means\b|\bwhy (you|hire|choose)\b|\breasons to\b|\btips (for|to)\b|\bsigns (of|you)\b|\bbenefits of\b|\beverything you need\b|\bsitemap\s+on\b|\bcareers,?\s*perks\b|\binformation about brokerage services\b|\bconsumer protection notice\b/i;

const HEADLINE_PATTERNS = [
  /\b(what it means|why you should|why hire|why choose|top reasons|reasons to|how to|things to know|tips for|signs you need|when to replace|is it time|pros and cons|difference between|everything you need|guide to|benefits of|reviews for|complaints about)\b/i,
  /\b(best|top)\s+\d+/i,
  /\?$/,
];

function isEditorialHeadline(text: string): boolean {
  return HEADLINE_PATTERNS.some((p) => p.test(text));
}

const GENERIC_NAME =
  /^(home|homepage|welcome|index|official site|official website|contact us|about us|contact|about|us|roster|agents|our agents|meet our agents|team members|leadership|leadership team|meet our team|reviews|realtor reviews|real estate|services|locations|staff|meet the team|our team|customer reviews|client reviews|privacy policy|terms of service|terms of use|cookie policy|sitemap|careers|perks \+ culture|sellersbuyers|buyers and sellers|realtor|realtors|broker|brokers|listings|featured listings|search|advanced search|property search|map search|mls search|properties|property|idx|untitled)$/i;

function titleCase(s: string): string {
  return s
    .split(/\s+/)
    .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
}

function cleanDomainBrand(domain: string): string {
  const base = (domain.split(".")[0] || domain)
    .replace(/^www\./i, "")
    .replace(/[-_]+/g, " ");
  return titleCase(base);
}

export function companyNameFrom(title: string | undefined, domain: string): string {
  const fromDomain = cleanDomainBrand(domain);
  if (!title) return fromDomain;

  // Split by common title separators
  const segments = title
    .split(/\s+[-–—|:•]\s+|[|•]/)
    .map((s) => s.trim().replace(/[®™]/g, "").trim())
    .filter(Boolean);

  if (segments.length === 0) return fromDomain;

  // If first segment looks like an article headline or generic label, find brand segment
  let candidate = segments[0]!;
  if ((isEditorialHeadline(candidate) || GENERIC_NAME.test(candidate)) && segments.length > 1) {
    const brandSeg = segments.find((s) => !isEditorialHeadline(s) && !GENERIC_NAME.test(s));
    if (brandSeg) {
      candidate = brandSeg;
    } else {
      const lastSeg = segments[segments.length - 1]!;
      if (!isEditorialHeadline(lastSeg)) {
        candidate = lastSeg;
      }
    }
  }

  if (GENERIC_NAME.test(candidate)) return fromDomain;

  // Strip leading utility phrases
  candidate = candidate.replace(/^(?:Contact\s+Us:?|Contact|Meet our Team:?|Meet the Team:?|Meet\s+|Welcome to)\s+/i, "").trim();

  // Strip trailing geo clauses like "in Dallas TX", "near Austin", "serving Houston"
  candidate = candidate.replace(/\b(in|near|for|serving)\s+[A-Z][\w\s,.]*$/i, "").trim();

  // If candidate still looks like an editorial headline or listicle, fallback to domain brand
  if (isEditorialHeadline(candidate)) return fromDomain;

  // Reject navigation / utility / career subpage fragments and fall back to domain brand
  if (
    /\b(meet\s+our\s+agents|careers,?\s*perks|sitemap\s+on|get\s+to\s+know\s+our|privacy\s+policy|terms\s+of\s+service|sellersbuyers)\b/i.test(
      candidate
    )
  ) {
    return fromDomain;
  }

  // Reject URL paths (e.g. "roster/Agents"), pure cities, pure digits, generic buttons
  if (
    candidate.includes("/") ||
    candidate.length < 2 ||
    candidate.length > 55 ||
    GENERIC_NAME.test(candidate) ||
    /^\d/.test(candidate)
  ) {
    return fromDomain;
  }

  return candidate;
}

/**
 * Strict anti-dump pre-filter for search results:
 * Blocks web design agencies, SEO/marketing firms, software/SaaS vendors, schools/courses,
 * casual 1-room sublets, and user-defined negative keywords unless explicitly searched for.
 */
export function isOffNicheSearchResult(input: {
  title?: string;
  content?: string;
  domain?: string;
  url?: string;
  targetKeyword?: string;
  subNiche?: string;
  negativeKeywords?: string[];
  businessType?: "residential" | "commercial" | "both";
}): boolean {
  const kwLower = (input.targetKeyword || "").toLowerCase();
  const subLower = (input.subNiche || "").toLowerCase();
  const titleLower = (input.title || "").toLowerCase();
  const contentLower = (input.content || "").toLowerCase();
  const domainLower = (input.domain || input.url || "").toLowerCase();
  const titleAndDomain = `${titleLower} ${domainLower}`;
  const fullText = `${titleLower} ${domainLower} ${contentLower}`;

  // 1. Check user-specified negative keywords against title and domain (split long clauses safely)
  if (input.negativeKeywords && input.negativeKeywords.length > 0) {
    for (const neg of input.negativeKeywords) {
      const cleanNeg = neg.trim().toLowerCase().replace(/[.!?]+$/, "");
      if (!cleanNeg) continue;
      if (cleanNeg.length >= 3 && cleanNeg.split(/\s+/).length <= 4 && titleAndDomain.includes(cleanNeg)) {
        return true;
      }
      if (/solo\s+agents?|one-person|individual\s+agent/i.test(cleanNeg)) {
        if (/\b(solo\s+agent|individual\s+agent|one-person\s+operation)\b/i.test(titleAndDomain)) {
          return true;
        }
      }
    }
  }

  // 1b. Block Chambers of Commerce, Municipal/Visitor Bureaus, Banks & Insurance unless explicitly in ICP
  const wantsFinanceOrCivic =
    /\b(bank|banking|credit\s*union|insurance|chamber\s*of\s*commerce|municipality|government|non-?profit)\b/i.test(
      `${kwLower} ${subLower}`
    );
  if (!wantsFinanceOrCivic) {
    if (
      /\b(chamber\s+of\s+commerce|visitors?\s+bureau|economic\s+development\s+corp|federal\s+credit\s+union|community\s+bank|national\s+bank|private\s+banking|member\s+fdic|insurance\s+(?:agency|planning|brokers?|solutions))\b/i.test(
        titleAndDomain
      ) ||
      /(?:chamber\.com|chamber\.org|banktx\.com|fcu\.org)/i.test(domainLower)
    ) {
      return true;
    }
  }
  const userWantsMarketingOrTech = isMarketingOrTechTarget(
    input.targetKeyword ? [input.targetKeyword] : [],
    input.subNiche
  );

  if (!userWantsMarketingOrTech) {
    // Check vendor domains and vendor IDENTITY headlines/hero copy only (never footer "website design by" credits)
    const identityWindow = `${titleLower} ${domainLower} ${contentLower.slice(0, 650)}`;
    if (
      /webdesign|webdev|digitalmarketing|seoagency|marketingagency|mediagroup|designstudio|creativeagency|softwaresolutions|appdev|itservices|realtorwebsites|realestateschool|realestatenews|inman\.com|housingwire|therealdeal|rismedia|bisnow|globest|texasrealestate|trec\.texas|logistics|freight|trucking|drayage|supplychain|movers|vanlines|autotransport|courier|warehousing|fulfillment|staffing|datasetlabs/i.test(
        domainLower
      ) ||
      (/\.(?:ai|io)$/.test(domainLower) && /\b(ai\s*platform|analytics\s*platform|data\s*platform|saas|api\s*documentation|machine\s*learning)\b/i.test(identityWindow))
    ) {
      return true;
    }

    const domainLooksAuthenticRe =
      /(?:real\s*estate|realty|realtor|properties|brokerage|homes?tx|homestx)/i.test(domainLower);

    if (
      !domainLooksAuthenticRe &&
      /\b(web\s*design(?:\s+agency|\s+company|\s+for|\s+services|\s+studio)?|website\s*design(?:\s+agency|\s+company)?|website\s*development\s*(?:agency|company)|custom\s*websites?\s*for|digital\s*marketing\s*(?:agency|company|services)|seo\s*(?:agency|company|services|experts|for\s+realtors|for\s+real\s+estate|for\s+contractors)|ppc\s*(?:agency|management)|social\s*media\s*marketing\s*agency|branding\s*agency|lead\s*generation\s*(?:agency|company|for)|marketing\s*(?:agency|solutions|company)\s*for\s*(?:realtors|real\s*estate|hvac|contractors|property\s*managers)|idx\s*website\s*(?:provider|builder|design)|real\s*estate\s*crm\s*(?:software|platform)|property\s*management\s*software|vacation\s*rental\s*software|real\s*estate\s*school|licensing\s*course|exam\s*prep|virtual\s*assistant\s*company|ai\s*(?:data|analytics|platform|copilot)\s*for|data\s*platform\s*for|logistics\s*(?:company|services|solutions|group|management)|freight\s*(?:broker|brokerage|forwarding|forwarder|services|company|shipping|transport)|trucking\s*(?:company|services|dispatch)|drayage|3pl\b|third[- ]party\s*logistics|supply\s*chain\s*(?:management|solutions|company)|cargo\s*(?:shipping|transport|services)|warehouse\s*(?:distribution|logistics|fulfillment)|courier\s*(?:service|company|delivery)|moving\s*(?:company|services|and\s*storage)|local\s*movers|long\s*distance\s*movers|van\s*lines|auto\s*transport|fleet\s*management|staffing\s*(?:agency|firm|company)|recruiting\s*(?:agency|firm)|accounting\s*firm|cpa\s*firm)\b/i.test(
        identityWindow
      )
    ) {
      return true;
    }
  } else if (fullText.length > 50) {
    // If the user explicitly wants digital marketing/tech agency, reject pure real estate / property / vacation rental platforms
    const isPureRealEstateBrokerage =
      /\b(homes?\s*for\s*sale|mls\s*search|featured\s*listings|real\s*estate\s*agents?|realtor|brokerage|property\s*management|vacation\s*rentals?|book\s*direct)\b/i.test(
        titleAndDomain
      ) &&
      !/\b(marketing|agency|lead\s*generation|seo|social\s*media|advertising|web\s*design|digital\s*strategy|consulting)\b/i.test(
        fullText
      );
    if (isPureRealEstateBrokerage) return true;
  }

  // 3. Cross-niche separation: Real Estate Brokerages vs Pure Vacation Rental / STR Platforms
  const isPureReBrokerageTarget =
    (subLower === "residential_real_estate" ||
      subLower === "residential_re" ||
      /\b(real\s*estate\s*(?:brokerage|team|broker|agent)|realtors?|realty)\b/i.test(`${kwLower} ${subLower}`)) &&
    !/\b(vacation|airbnb|vrbo|str|short[- ]term|holiday|cabin|beach\s*house)\b/i.test(`${kwLower} ${subLower}`);

  if (isPureReBrokerageTarget && fullText.length > 50) {
    const isPureVacationOrStrPlatform =
      /\b(vacation\s*rentals?|book\s*direct|nightly\s*rentals?|cabin\s*rentals?|beach\s*rentals?|guest\s*reservations?|guesty|hostaway|ownerrez|lodgify)\b/i.test(
        titleAndDomain
      ) &&
      !/\b(brokerage|realtor|realty|real\s*estate\s*team|buy\s*a\s*home|sell\s*a\s*home|homes?\s*for\s*sale)\b/i.test(
        fullText
      );
    if (isPureVacationOrStrPlatform) return true;
  }

  // 4. Cross-niche separation: STR / Vacation Rental Managers vs Pure Residential Buyer Brokerages
  const isPureStrTarget =
    (subLower === "airbnb_str" ||
      subLower === "airbnb_str_vrm" ||
      subLower === "airbnb_active_hosts" ||
      subLower === "str_cohost_hospitality" ||
      /\b(vacation\s*rental|short[- ]term\s*rental|airbnb|vrbo|co-?host)\b/i.test(`${kwLower} ${subLower}`)) &&
    !/\b(realtor|residential\s*real\s*estate\s*brokerage)\b/i.test(`${kwLower} ${subLower}`);

  if (isPureStrTarget && fullText.length > 50) {
    const isPureResidentialBuyerAgent =
      /\b(homes?\s*for\s*sale|buyer's\s*agent|listing\s*agent|mortgage)\b/i.test(titleAndDomain) &&
      !/\b(vacation|str|short[- ]term|airbnb|vrbo|co-?host|guest|turnkey|nightly|book\s*direct|rental\s*management)\b/i.test(
        fullText
      );
    if (isPureResidentialBuyerAgent) return true;
  }

  // 5. When targeting Real Estate / STR / Property Management, reject search results that have zero real estate / housing / rental terms
  const isRealEstateOrStrTarget =
    !userWantsMarketingOrTech &&
    /\b(real\s*estate|realtor|realty|broker|property\s*management|vacation\s*rental|short[- ]term\s*rental|airbnb|vrbo|co-?host|corporate\s*housing|furnished|multifamily|leasing|cabin|villa|beach\s*house)\b/i.test(
      `${kwLower} ${subLower}`
    );

  if (isRealEstateOrStrTarget && fullText.length > 60) {
    const hasAnyRealEstateSignal =
      /\b(real\s*estate|realtors?|realty|broker|brokerage|property|properties|rental|rentals|airbnb|vrbo|host|co-?host|housing|furnished|apartment|apartments|multifamily|condo|townhome|villa|villas|cabin|cabins|chalet|beach\s*house|resort|hospitality|stay|stays|lodging|leasing|tenant|landlord|home|homes|house|houses|cre\b|idx|mls|concierge)\b/i.test(
        fullText
      );
    if (!hasAnyRealEstateSignal) {
      return true;
    }
  }

  // 6. When targeting Airbnb / STR Management, block casual 1-room sublets or cleaning-only gigs
  if (/\b(airbnb|vrbo|vacation\s*rental|short[- ]term\s*rental|co-?host)\b/i.test(`${kwLower} ${subLower}`)) {
    if (
      /\b(room\s*for\s*rent|shared\s*room|roommate\s*wanted|sublet\s*my\s*room|how\s*to\s*start\s*an\s*airbnb|airbnb\s*cleaning\s*only)\b/i.test(
        fullText
      )
    ) {
      return true;
    }
  }

  // 7. Strict HVAC anti-dump & Real Estate separation
  const isHvacTarget =
    !userWantsMarketingOrTech &&
    /\b(hvac|air\s*conditioning|heating|furnace|heat\s*pump|ac\s*replacement|refrigeration|ductless)\b/i.test(
      `${kwLower} ${subLower}`
    );

  if (isHvacTarget && fullText.length > 60) {
    // Block HVAC parts wholesale/supply houses, job boards, and Real Estate listings
    if (
      /\b(supply\s*house|parts\s*wholesale|parts\s*distributor|hvac\s*parts\s*online|hvac\s*jobs|indeed\.com|ziprecruiter|real\s*estate\s*brokerage|homes?\s*for\s*sale|vacation\s*rentals?|airbnb\s*management)\b/i.test(
        titleAndDomain
      )
    ) {
      return true;
    }
    const hasHvacContractorSignal =
      /\b(hvac|heating|air\s*conditioning|cooling|furnace|heat\s*pump|ductless|mini\s*split|ac\s*repair|ac\s*replacement|refrigeration|thermostat|airflow|mechanical\s*contractor)\b/i.test(
        fullText
      );
    if (!hasHvacContractorSignal) {
      return true;
    }
  }

  // 8. Cross-niche guard for Product Marketing / Custom ICPs:
  // When user is NOT targeting Real Estate/STR and NOT targeting HVAC, block pure Real Estate
  // brokerages and pure HVAC contractors from leaking into custom/product ICP results.
  const isCustomOrProductTarget =
    !isRealEstateOrStrTarget && !isHvacTarget && kwLower.trim().length > 0;

  if (isCustomOrProductTarget && fullText.length > 50) {
    const kwTokens = kwLower
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 4 && !["company", "services", "local", "business", "agency", "group"].includes(t));
    const matchesTargetInTitle = kwTokens.some((t) => titleAndDomain.includes(t));

    if (!matchesTargetInTitle) {
      const looksPureRealEstate =
        /\b(homes?\s*for\s*sale|mls\s*search|featured\s*listings|real\s*estate\s*(?:brokerage|agent|agency)|realtor|vacation\s*rentals?|airbnb\s*management)\b/i.test(
          titleAndDomain
        );
      const looksPureHvac =
        /\b(hvac\s*(?:contractor|company|repair|service)|air\s*conditioning\s*(?:repair|installation)|heating\s+and\s+cooling|furnace\s*repair)\b/i.test(
          titleAndDomain
        );
      if (looksPureRealEstate || looksPureHvac) {
        return true;
      }
    }
  }

  return false;
}

const PHONE_REGEX = /(?:\+?1[-.\s]?)?\(?([0-9]{3})\)?[-.\s]?([0-9]{3})[-.\s]?([0-9]{4})/;
const ADDRESS_REGEX =
  /\b(\d{1,5}\s+[A-Za-z0-9.\s]{2,25}\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Court|Ct|Pkwy|Parkway|Hwy|Highway))\b/i;

export class SearchProviderError extends Error {
  constructor(
    message: string,
    public fatal: boolean,
    public retryable = false,
  ) {
    super(message);
    this.name = "SearchProviderError";
  }
}

/** Runs ONE planned query and returns clean, company-owned-website candidates. */
export async function runPlannedQuery(
  item: PlannedQuery,
  apiKey: string,
  opts: {
    maxResults?: number;
    seenDomains?: Set<string>;
    excludeDomains?: string[];
    excludeRotateOffset?: number;
    negativeKeywords?: string[];
    subNiche?: string;
    businessType?: "residential" | "commercial" | "both";
    timeoutMs?: number;
  } = {},
): Promise<DiscoveredCandidate[]> {
  const seen = opts.seenDomains ?? new Set<string>();

  // Rotate the 90-domain exclude slice when DB has >90 rows so Tavily discovers fresh prospects
  const userExcludes = (opts.excludeDomains ?? []).map((d) => d.toLowerCase().replace(/^www\./, ""));
  let slicedUserExcludes = userExcludes;
  if (userExcludes.length > 90) {
    const start = Math.abs(opts.excludeRotateOffset ?? 0) % userExcludes.length;
    slicedUserExcludes = [
      ...userExcludes.slice(start, start + 90),
      ...userExcludes.slice(0, Math.max(0, 90 - (userExcludes.length - start))),
    ];
  }
  const dynamicExcludes = Array.from(
    new Set([...slicedUserExcludes.slice(0, 90), ...EXCLUDED_AGGREGATOR_DOMAINS])
  ).slice(0, 140);

  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      api_key: apiKey,
      query: item.queryText,
      search_depth: "basic",
      max_results: Math.min(Math.max(opts.maxResults ?? 10, 1), 20),
      exclude_domains: dynamicExcludes,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
  });

  if (!response.ok) {
    const body = (await response.text().catch(() => "")).slice(0, 160);
    if (response.status === 401 || response.status === 403) {
      throw new SearchProviderError("Search provider rejected the API key. Check TAVILY_API_KEY.", true, false);
    }
    if (response.status === 429) {
      throw new SearchProviderError("Search provider rate limit hit (HTTP 429) — backing off and retrying.", false, true);
    }
    if (response.status === 432 || response.status === 433) {
      throw new SearchProviderError("Tavily monthly credit/plan limit reached (HTTP 432/433). Top up Tavily or switch key.", true, false);
    }
    throw new SearchProviderError(`Search provider returned HTTP ${response.status}: ${body}`, false, response.status >= 500);
  }

  const data = (await response.json()) as { results?: Array<Record<string, unknown>> };
  const out: DiscoveredCandidate[] = [];

  for (const r of data.results ?? []) {
    const url = typeof r.url === "string" ? r.url : "";
    if (!url) continue;
    const title = typeof r.title === "string" ? r.title : undefined;
    const content = typeof r.content === "string" ? r.content : "";

    const site = normalizeWebsite(url);
    if (!site.ok) continue;
    const domain = site.value.domain.toLowerCase();
    if (seen.has(domain)) continue;
    if (/\.(gov|edu|mil)$/.test(domain)) continue;
    if (EXCLUDED_AGGREGATOR_DOMAINS.some((agg) => domain === agg || domain.endsWith(`.${agg}`))) continue;

    let pathname = "/";
    let origin = site.value.url;
    try {
      const parsed = new URL(site.value.url);
      pathname = parsed.pathname;
      origin = parsed.origin;
    } catch {
      // keep normalized url
    }
    if (JUNK_PATH.test(pathname)) continue;
    if (title && LISTICLE_TITLE.test(title)) continue;
    if (
      isOffNicheSearchResult({
        title,
        content,
        domain,
        targetKeyword: item.keyword,
        subNiche: opts.subNiche,
        negativeKeywords: opts.negativeKeywords,
        businessType: opts.businessType,
      })
    ) {
      continue;
    }

    seen.add(domain);

    let phone: string | null = null;
    const phoneMatch = content.match(PHONE_REGEX);
    if (phoneMatch) phone = normalizeUsPhone(phoneMatch[0])?.display ?? null;
    const street = content.match(ADDRESS_REGEX)?.[1]?.trim() ?? null;

    out.push({
      name: companyNameFrom(title, domain),
      website: origin,
      phone,
      street,
      city: item.city || null,
      state: item.state,
      zip: null,
      provider: "tavily_search",
      providerRef: `tavily_${domain}`,
      sourceUrl: url,
      rawPayload: { title, url, query: item.queryText, score: r.score },
    });
  }

  return out;
}
