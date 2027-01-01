import type { CrawledPage } from "../crawler";
import type { FactCandidate } from "./types";
import type { RuleConfig } from "@/server/domain/rules";
import { extractSnippet } from "./text_utils";

interface ServiceRule {
  key:
    | "hvac"
    | "residential"
    | "commercial"
    | "replacement"
    | "installation"
    | "repair"
    | "maintenance"
    | "emergency"
    | "indoor_air_quality"
    | "str_vacation_rental"
    | "after_hours_24_7_need";
  patterns: RegExp[];
  confidence: number;
}

const SERVICE_RULES: ServiceRule[] = [
  {
    key: "replacement",
    patterns: [
      /\b(?:ac|air\s+conditioning|hvac|furnace|heat\s+pump|system|roof|water\s+heater|solar)\s+replacement\b/i,
      /\b(?:replace|replacing)\s+(?:your\s+)?(?:old\s+)?(?:ac|hvac|furnace|unit|system|roof)\b/i,
      /\b(?:complete\s+)?(?:system|unit|roof)\s+replacements?\b/i,
      // Real Estate & STR high-ticket services
      /\b(?:residential|commercial|luxury)\s+(?:real\s+estate|brokerage|listings?|property\s+management|vacation\s+rentals?)\b/i,
      /\b(?:buying|selling|leasing|managing)\s+(?:homes?|properties|real\s+estate|vacation\s+rentals?|short[- ]term\s+rentals?)\b/i,
      // Medical / Dental high-ticket services
      /\b(?:dental\s+implants?|cosmetic\s+dentistry|orthodontics?|invisalign|patient\s+care|medical\s+treatments?|specialty\s+clinic|aesthetic\s+treatments?)\b/i,
      // Legal high-ticket services
      /\b(?:personal\s+injury|trial\s+attorneys?|case\s+evaluation|legal\s+representation)\b/i,
    ],
    confidence: 0.94,
  },
  {
    key: "installation",
    patterns: [
      /\b(?:hvac|ac|air\s+conditioning|heating|furnace|heat\s+pump|solar|roofing|plumbing)\s+installation\b/i,
      /\bnew\s+(?:hvac|ac|system|unit|solar|roof)\s+installation\b/i,
      /\binstall(?:ing)?\s+(?:new\s+)?(?:high-efficiency\s+)?(?:systems?|units?|hvac|ac|solar\s+panels?)\b/i,
      // Real Estate / STR / Medical / Professional core service delivery
      /\b(?:full-service\s+(?:brokerage|property\s+management|vacation\s+rental)|property\s+management\s+services?|featured\s+listings?|short[- ]term\s+rental\s+management)\b/i,
      /\b(?:new\s+patient\s+appointments?|book\s+a\s+consultation|board-certified\s+physicians?|healthcare\s+providers?)\b/i,
    ],
    confidence: 0.93,
  },
  {
    key: "residential",
    patterns: [
      /\bresidential\s+(?:hvac|heating|air\s+conditioning|cooling|services?|customers?|real\s+estate|properties|property\s+management|brokerage|solar|roofing|plumbing|sales|leasing|listings?|homes?)\b/i,
      /\bfor\s+(?:homeowners|patients|families|home\s+buyers|home\s+sellers)\b/i,
      /\bhome\s+(?:comfort|heating|cooling|buyers|sellers|owners)\b/i,
      /\b(?:homes?\s+for\s+sale|featured\s+listings?|active\s+listings?|mls\s+(?:search|listings?)|buying\s+(?:a\s+)?home|selling\s+(?:a\s+)?home|buyers?\s+and\s+sellers?)\b/i,
      /\b(?:single[- ]family\s+homes?|luxury\s+homes?|condos?\s+and\s+townhomes?|vacation\s+rentals?|short[- ]term\s+rentals?|vacation\s+homes?|airbnb\s+management)\b/i,
      /\b(?:family\s+medicine|family\s+dentistry|patient-centered\s+care)\b/i,
      /\bresidential\s+specialist\b/i,
    ],
    confidence: 0.92,
  },
  {
    key: "commercial",
    patterns: [
      /\bcommercial\s+(?:hvac|heating|cooling|refrigeration|services?|systems?|real\s+estate|properties|property\s+management|brokerage|leasing|roofing|plumbing|solar|sales|development|advisors?)\b/i,
      /\brooftop\s+units?\b/i,
      /\b(?:tenant\s+representation|landlord\s+representation|industrial\s+(?:properties|real\s+estate|leasing|warehouses?)|office\s+and\s+retail\s+leasing|triple\s+net|cre\s+brokerage|investment\s+sales)\b/i,
      /\bcommercial\s+(?:maintenance|leasing|brokerage|management)\b/i,
    ],
    confidence: 0.90,
  },
  {
    key: "repair",
    patterns: [
      /\b(?:hvac|ac|air\s+conditioning|heating|furnace|roof|plumbing)\s+repairs?\b/i,
      /\bemergency\s+repairs?\b/i,
      /\bfix\s+your\s+(?:ac|furnace|heat|cooling|roof)\b/i,
    ],
    confidence: 0.90,
  },
  {
    key: "maintenance",
    patterns: [
      /\b(?:preventative\s+)?(?:hvac|ac|heating|property|routine|preventive)\s+(?:maintenance|care)\b/i,
      /\b(?:annual|seasonal)\s+(?:tune-?ups?|checkups?|exams?)\b/i,
      /\bsafety\s+inspections?\b/i,
    ],
    confidence: 0.88,
  },
  {
    key: "emergency",
    patterns: [
      /\b24\/7\s+(?:emergency\s+)?(?:service|repairs?|response|care|support|guest\s+support|concierge|maintenance)\b/i,
      /\b(?:emergency|urgent)\s+(?:hvac|heating|ac|medical|dental|care|maintenance)\s+(?:service|appointments?|dispatch)?\b/i,
      /\bafter-hours\s+(?:service|support|check-?in|emergency)\b/i,
    ],
    confidence: 0.91,
  },
  {
    key: "indoor_air_quality",
    patterns: [
      /\bindoor\s+air\s+quality\b/i,
      /\bair\s+(?:purification|purifiers?|filtration|scrubbers?)\b/i,
      /\bduct\s+cleaning\b/i,
      /\bdehumidifiers?\b/i,
    ],
    confidence: 0.89,
  },
  {
    key: "str_vacation_rental",
    patterns: [
      /\b(?:vacation\s+rental|short[- ]term\s+rental|airbnb|vrbo)\s+(?:property\s+)?(?:management|managers?|company|co-?hosting|concierge|services?|portfolio|homes?|properties|listings?)\b/i,
      /\b(?:full[- ]service\s+(?:airbnb|vacation\s+rental|short[- ]term\s+rental)|co-?hosting\s+services?|vacation\s+home\s+(?:management|rentals?)|serviced\s+apartments?|aparthotel|corporate\s+housing(?:\s+management|\s+provider)?|furnished\s+(?:corporate\s+)?(?:apartments?|housing|rentals?)|mid[- ]term\s+rentals?)\b/i,
      /\b(?:maximize\s+your\s+(?:rental|airbnb|vacation\s+home)\s+(?:income|revenue)|dynamic\s+pricing|guest\s+screening|turnover\s+cleaning|24\/7\s+guest\s+(?:support|communication|concierge)|book\s+direct\s+(?:and\s+save|vacation\s+rentals?)|luxury\s+(?:cabin|villa|beach\s+house)\s+rentals?|airbnb\s+superhost)\b/i,
    ],
    confidence: 0.95,
  },
  {
    key: "after_hours_24_7_need",
    patterns: [
      /\b(?:24\/7|24\s+hours?|round[- ]the[- ]clock|after[- ]hours)\s+(?:guest\s+support|concierge|guest\s+communication|check-?in|maintenance|emergency|booking|service|support)\b/i,
      /\b(?:guest\s+concierge|instant\s+booking|book\s+direct|late\s+check-?in|self\s+check-?in|keyless\s+entry|smart\s+lock|guest\s+inquiries|reservation\s+inquiries|emergency\s+dispatch)\b/i,
      /\b(?:vacation\s+rental\s+management|short[- ]term\s+rental\s+management|airbnb\s+management|property\s+management|corporate\s+housing|vacation\s+rentals?)\b/i,
    ],
    confidence: 0.92,
  },
  {
    key: "hvac",
    patterns: [
      /\b(?:hvac|heating\s+(?:and|&)\s+(?:cooling|air))\b/i,
      /\bair\s+conditioning\s+contractor\b/i,
      /\bheating\s+contractor\b/i,
      // Core target industry match for non-HVAC niches so ICP fit scoring rewards verified niche websites
      /\b(?:real\s+estate\s+(?:brokerage|agency|group|team|firm|advisors?|company)|property\s+management|realtors?|commercial\s+real\s+estate)\b/i,
      /\b(?:vacation\s+rental(?:\s+management|\s+company|\s+homes?)?|short[- ]term\s+rental|airbnb\s+(?:management|co-?host|superhost|rentals?)|serviced\s+apartments?|corporate\s+housing|furnished\s+apartments?)\b/i,
      /\b(?:medical\s+(?:clinic|center|practice)|healthcare\s+clinic|dental\s+(?:clinic|practice|office)|medspa)\b/i,
      /\b(?:solar\s+(?:company|installer|contractor)|roofing\s+(?:company|contractor)|plumbing\s+(?:company|contractor)|law\s+firm)\b/i,
    ],
    confidence: 0.95,
  },
];

const OFF_NICHE_VENDOR_HEADLINE_REGEX =
  /\b(web\s*design\s*(?:agency|company|studio|services|for)|website\s*(?:design|development)\s*(?:agency|company|services)?|custom\s*websites?\s*for\s*(?:realtors|real\s*estate|contractors|hvac)|digital\s*marketing\s*(?:agency|company|firm|services)|seo\s*(?:agency|company|services|for\s+realtors|for\s+real\s+estate|for\s+contractors)|ppc\s*management\s*agency|social\s*media\s*marketing\s*agency|branding\s*(?:agency|studio)|lead\s*generation\s*(?:agency|company)|marketing\s*(?:agency|solutions)\s*for\s*(?:realtors|real\s*estate|property\s*managers|contractors)|software\s*(?:development\s*company|vendor|solutions)|it\s*(?:managed\s*services|support\s*company|consulting)|logistics\s*(?:company|services|solutions|group|management|inc|llc)|freight\s*(?:broker|brokerage|forwarding|forwarder|services|company|shipping|transport)|trucking\s*(?:company|services|dispatch)|drayage|3pl\b|third[- ]party\s*logistics|supply\s*chain\s*(?:management|solutions|company)|cargo\s*(?:shipping|transport|services)|warehouse\s*(?:distribution|logistics|fulfillment)|courier\s*(?:service|company|delivery)|moving\s*(?:company|services|and\s*storage)|local\s*movers|long\s*distance\s*movers|van\s*lines|auto\s*transport|fleet\s*management|staffing\s*(?:agency|firm|company)|recruiting\s*(?:agency|firm)|accounting\s*firm|cpa\s*firm|real\s*estate\s*school|pre-?license\s*course|exam\s*prep|idx\s*website\s*provider|virtual\s*assistant\s*(?:agency|services))\b/i;

const OFF_NICHE_VENDOR_BODY_REGEX =
  /\b(we\s+(?:design|build|develop)\s+websites\s+for|our\s+(?:web\s+design|digital\s+marketing|seo)\s+agency|full[- ]service\s+(?:digital\s+marketing|web\s+design|logistics|freight\s+brokerage|moving|staffing)\s+(?:agency|company|provider)|freight\s+forwarding\s+and\s+logistics|supply\s+chain\s+and\s+logistics|truckload\s+and\s+ltl\s+freight|drayage\s+and\s+transloading)\b/i;

const CASUAL_HOST_REGEX =
  /\b(renting\s+my\s+(?:spare\s+)?room|shared\s+room\s+for\s+rent|roommate\s+wanted|sublet\s+my\s+(?:room|apartment)|temporary\s+sublet\s+1\s+room)\b/i;

export function extractServices(pages: CrawledPage[], ruleConfig?: RuleConfig): FactCandidate[] {
  const discovered = new Map<string, FactCandidate>();

  const targetKeywords = ruleConfig?.discovery?.keywords ?? [];
  const subNicheVal = ruleConfig?.discovery?.subNiche ?? "";
  const joinedKeywords = `${targetKeywords.join(" ")} ${subNicheVal}`.toLowerCase();

  const isHvacTarget = /\b(hvac|heating|air\s*conditioning|cooling|furnace|heat\s*pump|ac\s*replacement|refrigeration|ductless|mini\s*split)\b/i.test(
    joinedKeywords
  );
  const isRealEstateOrStrTarget =
    /\b(real\s*estate|realtor|realty|broker|property\s*management|vacation\s*rental|short[- ]term\s*rental|airbnb|vrbo|co-?host|corporate\s*housing|furnished|multifamily|leasing|cabin|villa|beach\s*house)\b/i.test(
      joinedKeywords
    ) && !isHvacTarget;

  const HVAC_SKIP_ON_RE = new Set(["hvac", "replacement", "installation", "repair", "indoor_air_quality"]);

  for (const page of pages) {
    const text = page.cleanText;
    if (!text) continue;

    for (const rule of SERVICE_RULES) {
      if (isRealEstateOrStrTarget && HVAC_SKIP_ON_RE.has(rule.key)) continue;
      if (discovered.has(rule.key)) continue;

      for (const pattern of rule.patterns) {
        const snippet = extractSnippet(text, pattern);
        if (snippet) {
          discovered.set(rule.key, {
            key: rule.key,
            value: "YES",
            confidence: rule.confidence,
            evidenceSnippet: snippet,
            sourceUrl: page.url,
          });
          break;
        }
      }
    }
  }

  const combinedTitleAndMeta = pages
    .map((p) => `${p.title || ""} ${p.metaDescription || ""} ${p.url || ""}`)
    .join(" ");
  const combinedText = pages.map((p) => p.cleanText || "").join(" ");
  const primaryUrl = pages[0]?.url || "";

  // Check if user is explicitly searching for a marketing/tech/agency/B2B/product-marketing ICP
  const userWantsMarketingOrTech =
    /\b(web\s*design|web\s*dev|marketing|seo|digital|social\s*media|content|youtube|creator|video|podcast|studio|software|saas|it\s*services|advertising|agency|agencies|ai\b|automation|logistics|freight|trucking|moving|staffing|recruiting|accounting|cpa|consulting|ecommerce|e-commerce|shopify|dealer|dealership|reseller|marketplace|product_marketing|voice\s*ai|coaching)\b/i.test(
      joinedKeywords
    );

  // 1. Detect Off-Niche B2B / Industrial Vendors (Web Dev, SEO/Marketing, Logistics, Freight, Moving, Software, Schools)
  const vendorHeadlineHit = extractSnippet(combinedTitleAndMeta, OFF_NICHE_VENDOR_HEADLINE_REGEX);
  const vendorBodyHit =
    !vendorHeadlineHit && OFF_NICHE_VENDOR_BODY_REGEX.test(combinedText)
      ? extractSnippet(combinedText, OFF_NICHE_VENDOR_BODY_REGEX)
      : null;

  if (!userWantsMarketingOrTech && (vendorHeadlineHit || vendorBodyHit)) {
    const snippet = vendorHeadlineHit || vendorBodyHit || "Off-niche B2B/industrial vendor";
    discovered.set("off_niche_vendor", {
      key: "off_niche_vendor",
      value: "YES",
      confidence: 0.96,
      evidenceSnippet: `Off-niche company detected: "${snippet}"`,
      sourceUrl: primaryUrl,
    });
    discovered.set("niche_verified", {
      key: "niche_verified",
      value: "NO",
      confidence: 0.96,
      evidenceSnippet: `Disqualified off-niche company rather than target prospect: "${snippet}"`,
      sourceUrl: primaryUrl,
    });
  }

  // 2. Check user-configured negativeKeywords against page title & meta
  const negKeywords = ruleConfig?.discovery?.negativeKeywords ?? [];
  if (!discovered.has("off_niche_vendor") && negKeywords.length > 0) {
    const lowerTitleMeta = combinedTitleAndMeta.toLowerCase();
    for (const neg of negKeywords) {
      const cleanNeg = neg.trim().toLowerCase();
      if (cleanNeg.length >= 3 && lowerTitleMeta.includes(cleanNeg)) {
        discovered.set("niche_verified", {
          key: "niche_verified",
          value: "NO",
          confidence: 0.94,
          evidenceSnippet: `Excluded by negative keyword "${neg}" in page title/metadata`,
          sourceUrl: primaryUrl,
        });
        break;
      }
    }
  }

  // 3. Detect Casual 1-Room / Temporary Host (when targeting professional STR / Property Managers)
  const casualHit = extractSnippet(combinedText, CASUAL_HOST_REGEX);
  if (casualHit && !discovered.has("str_vacation_rental")) {
    discovered.set("casual_host_only", {
      key: "casual_host_only",
      value: "YES",
      confidence: 0.92,
      evidenceSnippet: `Casual single-room / temporary sublet detected: "${casualHit}"`,
      sourceUrl: primaryUrl,
    });
  }

  // 4. Enforce Commercial vs Residential Polarity when website has clear focus
  // Guard: never mark a Real Estate site residential=NO if any residential/buying/listing cues appear in full text!
  if (combinedText.length > 150) {
    const hasResidential =
      discovered.has("residential") ||
      discovered.has("str_vacation_rental") ||
      (isRealEstateOrStrTarget &&
        /\b(homes?\s+for\s+sale|buy\s+a\s+home|sell\s+your\s+home|residential|realtor|single[- ]family|featured\s+listings?)\b/i.test(
          combinedText
        ));
    const hasCommercial = discovered.has("commercial");

    if (hasCommercial && !hasResidential) {
      discovered.set("residential", {
        key: "residential",
        value: "NO",
        confidence: 0.86,
        evidenceSnippet: "Exclusively commercial focus evidenced on crawled pages (no residential services listed)",
        sourceUrl: primaryUrl,
      });
    } else if (hasResidential && !hasCommercial) {
      discovered.set("commercial", {
        key: "commercial",
        value: "NO",
        confidence: 0.86,
        evidenceSnippet: "Exclusively residential focus evidenced on crawled pages (no commercial services listed)",
        sourceUrl: primaryUrl,
      });
    } else if (hasResidential && !discovered.has("residential")) {
      discovered.set("residential", {
        key: "residential",
        value: "YES",
        confidence: 0.88,
        evidenceSnippet: "Residential brokerage / homes for sale activity evidenced on website",
        sourceUrl: primaryUrl,
      });
    }
  }

  // 5. Verify Strict Niche Relevance (niche_verified = YES / NO)
  // Never allow generic single words like "real", "management", "commercial", "short", "term", "home"
  // to falsely verify an off-niche logistics, moving, or web agency website.
  if (!discovered.has("niche_verified") && (combinedText.length > 40 || combinedTitleAndMeta.length > 20)) {
    const fullLower = `${combinedTitleAndMeta} ${combinedText}`.toLowerCase();
    let matchedKeyword: string | null = null;

    const DOMAIN_ANCHOR_PHRASES = [
      "real estate",
      "realtor",
      "realtors",
      "realty",
      "brokerage",
      "property management",
      "property manager",
      "vacation rental",
      "vacation rentals",
      "short-term rental",
      "short term rental",
      "airbnb",
      "vrbo",
      "co-host",
      "co-hosting",
      "cohosting",
      "corporate housing",
      "furnished apartment",
      "furnished apartments",
      "serviced apartment",
      "serviced apartments",
      "multifamily",
      "tenant representation",
      "landlord representation",
      "commercial leasing",
      "cabin rental",
      "villa rental",
      "beach house rental",
      "vacation home",
      "book direct",
      "guesty",
      "hostaway",
      "hospitable",
      "ownerrez",
      "appfolio",
      "buildium",
      "hvac",
      "air conditioning",
      "heating and cooling",
      "furnace",
      "heat pump",
      "dental clinic",
      "dentist",
      "medical clinic",
      "medspa",
      "solar installer",
      "roofing contractor",
      "plumbing contractor",
      "law firm",
    ];

    // Combine explicit target keywords with any custom comma/& separated sub-niche phrases
    const subNicheTokens =
      subNicheVal &&
      ![
        "product_marketing",
        "property_management",
        "airbnb_str",
        "airbnb_str_vrm",
        "airbnb_active_hosts",
        "corporate_housing_mtr",
        "residential_real_estate",
        "residential_re",
        "commercial_real_estate",
        "commercial_re",
        "hvac_replacement",
        "hvac_emergency",
        "commercial_hvac",
      ].includes(subNicheVal.toLowerCase())
        ? subNicheVal
            .split(/[,;&|/]+/)
            .map((s) => s.trim())
            .filter((s) => s.length >= 3)
        : [];
    const effectiveKeywords = Array.from(new Set([...subNicheTokens, ...targetKeywords]));

    if (effectiveKeywords.length > 0) {
      const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const hasWholePhrase = (haystack: string, phrase: string) => {
        const parts = phrase.trim().split(/\s+/).filter(Boolean).map(escapeRe);
        if (parts.length === 0) return false;
        return new RegExp(`\\b${parts.join("[\\s\\-]+")}\\b`, "i").test(haystack);
      };

      // Company Identity Zone: title + meta description + URL/domain + opening hero copy (first 550 chars).
      // Verifying against the identity zone guarantees a bank or chamber of commerce never passes just
      // because its footer says "Follow us on social media"!
      const heroIntro = (pages[0]?.cleanText || "").slice(0, 550);
      const identityLower = `${combinedTitleAndMeta} ${heroIntro}`.toLowerCase();

      // Block institutional / banking / insurance / chamber sites unless user's ICP actually targets them
      const wantsFinanceOrCivic =
        /\b(bank|banking|credit\s*union|insurance|chamber\s*of\s*commerce|government|non-?profit)\b/i.test(
          joinedKeywords
        );
      const isCivicOrBankNoise =
        !wantsFinanceOrCivic &&
        /\b(chamber\s+of\s+commerce|visitors?\s+bureau|economic\s+development|member\s+fdic|private\s+banking|branch\s+president|charter\s+president|federal\s+credit\s+union|insurance\s+planning\s+solutions)\b/i.test(
          identityLower
        );

      if (isCivicOrBankNoise) {
        discovered.set("niche_verified", {
          key: "niche_verified",
          value: "NO",
          confidence: 0.96,
          evidenceSnippet: "Institutional / banking / chamber / insurance site outside target ICP",
          sourceUrl: primaryUrl,
        });
      } else {
        // 1. Check Identity Zone first (title + meta + domain/url + hero 550 chars) so passing mentions
        //    in a SaaS vendor's "Industries we serve" footer never falsely pass niche verification.
        const isTechVendorIdentity =
          !userWantsMarketingOrTech &&
          (/\.(?:ai|io)\b/i.test(primaryUrl) ||
            /\b(ai\s*platform|data\s*platform|analytics\s*platform|machine\s*learning|dataset|saas\s*platform|api\s*integration|developer\s*tools)\b/i.test(
              identityLower
            )) &&
          !/\b(real\s*estate\s*(?:brokerage|group|team)|realtor|realty|property\s*management)\b/i.test(identityLower);

        if (isTechVendorIdentity) {
          discovered.set("off_niche_vendor", {
            key: "off_niche_vendor",
            value: "YES",
            confidence: 0.95,
            evidenceSnippet: "Software / AI / SaaS platform outside target ICP",
            sourceUrl: primaryUrl,
          });
        } else {
          for (const kw of effectiveKeywords) {
            const kwClean = kw.trim().toLowerCase();
            if (kwClean.length < 3) continue;
            if (hasWholePhrase(identityLower, kwClean)) {
              matchedKeyword = kw;
              break;
            }
          }

          if (!matchedKeyword) {
            for (const phrase of DOMAIN_ANCHOR_PHRASES) {
              if (
                hasWholePhrase(joinedKeywords, phrase) &&
                (hasWholePhrase(identityLower, phrase) ||
                  (phrase.length >= 10 && hasWholePhrase(fullLower, phrase)))
              ) {
                matchedKeyword = phrase;
                break;
              }
            }
          }

          // 2. Real Estate / STR specific anchor match ONLY when targetKeywords are Real Estate / STR
          if (!matchedKeyword && isRealEstateOrStrTarget) {
            const reIdentityPat =
              /\b(real\s+estate|realtors?|realty|brokerage|property\s+manag(?:ement|er|ers)|vacation\s+rentals?|short[- ]term\s+rentals?|airbnb|vrbo|co-?host(?:ing)?|corporate\s+housing|homes?\s+for\s+sale|featured\s+listings?)\b/i;
            const idMatch = identityLower.match(reIdentityPat);
            if (idMatch) {
              matchedKeyword = idMatch[0];
            } else {
              // Secondary check: require >= 2 distinct real estate industry signals on body pages (never 1 incidental word)
              const hasListingsSignal = /\b(homes?\s+for\s+sale|active\s+listings?|featured\s+listings?|mls\s*#|idx|multiple\s+listing\s+service|open\s+house)\b/i.test(fullLower);
              const hasBrokerageSignal = /\b(real\s+estate\s+(?:brokerage|team|group|agency|agents?)|managing\s+broker|principal\s+broker|licensed\s+agents?|realty)\b/i.test(fullLower);
              if (hasListingsSignal && hasBrokerageSignal) {
                matchedKeyword = "real estate brokerage & listings";
              }
            }
          }

        // 3. Universal multi-token Identity Zone match for ANY custom ICP (zero industry hardcoding):
        //    Requires >=2 distinct meaningful tokens from a multi-word keyword (or the sole token of a 1-word keyword)
        //    to appear as WHOLE WORDS inside the company's identity zone (title/meta/hero), never random footer text.
        if (!matchedKeyword && !isRealEstateOrStrTarget) {
          const genericStopWords = new Set([
            "company", "companies", "services", "service", "firm", "firms", "group",
            "local", "top", "best", "near", "office", "center", "practice",
            "management", "manager", "managers", "commercial", "residential",
            "full", "team", "teams", "corporate", "private", "solutions",
            "advisors", "specialists", "partners", "provider", "providers",
            "brand", "brands", "business", "businesses", "online", "store",
          ]);
          for (const kw of effectiveKeywords) {
            const tokens = Array.from(
              new Set(
                kw
                  .toLowerCase()
                  .split(/[^a-z0-9]+/)
                  .filter((t) => t.length >= 3 && !genericStopWords.has(t))
              )
            );
            if (tokens.length === 0) continue;
            const requiredHits = tokens.length >= 2 ? 2 : 1;
            const hitsInIdentity = tokens.filter((t) => hasWholePhrase(identityLower, t)).length;
            if (hitsInIdentity >= requiredHits) {
              matchedKeyword = kw;
              break;
            }
          }
        }
      }
      } // close else for isCivicOrBankNoise & isTechVendorIdentity
    }

    // Strict niche-match gate: NEVER let an HVAC or Real Estate/STR signal falsely verify
    // a lead when the user is searching for a totally different niche / Product ICP!
    const hvacSignalCounts = isHvacTarget && discovered.has("hvac");
    const strSignalCounts = isRealEstateOrStrTarget && discovered.has("str_vacation_rental");

    if (matchedKeyword || hvacSignalCounts || strSignalCounts) {
      discovered.set("niche_verified", {
        key: "niche_verified",
        value: "YES",
        confidence: 0.95,
        evidenceSnippet: matchedKeyword
          ? `Verified match for target ICP anchor "${matchedKeyword}"`
          : "Verified core niche service signals on website",
        sourceUrl: primaryUrl,
      });
    } else if (targetKeywords.length > 0) {
      discovered.set("niche_verified", {
        key: "niche_verified",
        value: "NO",
        confidence: 0.92,
        evidenceSnippet: `No target ICP anchors (${targetKeywords.slice(0, 3).join(", ")}) found on website`,
        sourceUrl: primaryUrl,
      });
    }
  }

  return Array.from(discovered.values());
}
