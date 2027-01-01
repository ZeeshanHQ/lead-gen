import type { DiscoveredCandidate, DiscoveryAdapter, DiscoveryQuery, ProviderMetadata } from "./types";
import { buildQueryPlan, runPlannedQuery, SearchProviderError } from "./tavily_plan";
import { runDuckDuckGoFallback } from "./duckduckgo_fallback";

export const TAVILY_PROVIDER_METADATA: ProviderMetadata = {
  id: "tavily_search",
  name: "Tavily Search API (Real-Time Web Discovery)",
  description: "Real-time AI-optimized web search engine for discovering active business websites, contact details, and local listings across any target niche.",
  category: "search",
  requiresApiKey: true,
  costPerRequestUsd: 0.001,
  attributionNotice: "Search results powered by Tavily Search API (tavily.com).",
  retentionPolicyDays: 90,
};

// Known aggregators and social networks to exclude from direct contractor candidates
export const EXCLUDED_AGGREGATOR_DOMAINS = [
  "yelp.com",
  "angi.com",
  "thumbtack.com",
  "bbb.org",
  "yellowpages.com",
  "forbes.com",
  "wikipedia.org",
  "facebook.com",
  "instagram.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "tiktok.com",
  "reddit.com",
  "quora.com",
  "mapquest.com",
  "superpages.com",
  "expertise.com",
  "homeadvisor.com",
  "consumeraffairs.com",
  "chamberofcommerce.com",
  "indeed.com",
  "ziprecruiter.com",
  "glassdoor.com",
  "zillow.com",
  "realtor.com",
  "redfin.com",
  "trulia.com",
  "homes.com",
  "apartments.com",
  "loopnet.com",
  "healthgrades.com",
  "webmd.com",
  "zocdoc.com",
  "vitals.com",
  "manta.com",
  "nextdoor.com",
  "pinterest.com",
  "medium.com",
  "houzz.com",
  "porch.com",
  "trustpilot.com",
  "clutch.co",
  "crunchbase.com",
  "zoominfo.com",
  "dnb.com",
  "buildzoom.com",
  "networx.com",
  "bark.com",
  "birdeye.com",
  "angieslist.com",
  "google.com",
  "bing.com",
  "usnews.com",
  "nerdwallet.com",
  "investopedia.com",
  "energy.gov",
  "lawyers.com",
  "avvo.com",
  "justia.com",
  "findlaw.com",
  "martindale.com",
  "superlawyers.com",
  "psychologytoday.com",
  "ratemds.com",
  "doximity.com",
  "yellowbot.com",
  "citysearch.com",
  "merchantcircle.com",
  "alignable.com",
  "opencorporates.com",
  "bizapedia.com",
  "buzzfile.com",
  "datanyze.com",
  "businesswire.com",
  "pdf4pro.com",
  "thesolardirectory.com",
  "seamless.ai",
  "npino.com",
  "unpan.org",
  "allbiz.com",
  "rocketreach.co",
  "apollo.io",
  "upcity.com",
  "goodfirms.co",
  "yelp.com",
  "dexknows.com",
  "cylex.us.com",
  "ezlocal.com",
  "citysquares.com",
  "hotfrog.com",
  "brownbook.net",
  "hub.biz",
  "us-business.info",
  "opengovus.com",
  "corporationwiki.com",
  "bizstanding.com",
  "b2bhint.com",
  "company-detail.com",
  "find-us-here.com",
  "showmelocal.com",
  "local.com",
  "pr.com",
  "prnewswire.com",
  "globenewswire.com",
  "openpr.com",
  "24-7pressrelease.com",
  "issuewire.com",
  "einpresswire.com",
  "newstracklive.com",
  "airbnb.com",
  "vrbo.com",
  "booking.com",
  "expedia.com",
  "tripadvisor.com",
  "hotels.com",
  "homeaway.com",
  "vacasa.com",
  "evolve.com",
  "furnishedfinder.com",
  "designrush.com",
  "themanifest.com",
  "sortlist.com",
  "agencyspotter.com",
  "g2.com",
  "capterra.com",
  "softwareadvice.com",
  "getapp.com",
  "dribbble.com",
  "behance.net",
  "upwork.com",
  "fiverr.com",
  "realestatenews.com",
  "inman.com",
  "housingwire.com",
  "therealdeal.com",
  "rismedia.com",
  "nar.realtor",
  "realtor.org",
  "trec.texas.gov",
  "texasrealestate.com",
  "bisnow.com",
  "globest.com",
  "crexi.com",
  "movoto.com",
  "har.com",
  "realtor.ca",
];

export const STATE_NAMES: Record<string, string> = {
  TX: "Texas",
  FL: "Florida",
  GA: "Georgia",
  NC: "North Carolina",
  OH: "Ohio",
  AZ: "Arizona",
  IL: "Illinois",
  CA: "California",
  CO: "Colorado",
  PA: "Pennsylvania",
  TN: "Tennessee",
  VA: "Virginia",
  NY: "New York",
  WA: "Washington",
  NJ: "New Jersey",
  MI: "Michigan",
  NV: "Nevada",
  UT: "Utah",
  SC: "South Carolina",
};

/** Number of planned queries one discovery pass consumes for a given candidate limit. */
export const DISCOVERY_QUERY_BATCH_SIZE = 6;
export function discoveryWindowSize(limit: number): number {
  const maxBatches = Math.min(Math.max(Math.ceil((limit || 25) / 8), 4), 10);
  return maxBatches * DISCOVERY_QUERY_BATCH_SIZE;
}

export function getTavilyApiKey(config?: Record<string, unknown>): string {
  if (config && typeof config.apiKey === "string" && config.apiKey.trim().length > 5) {
    return config.apiKey.trim();
  }
  if (process.env.TAVILY_API_KEY && process.env.TAVILY_API_KEY.trim().length > 5) {
    return process.env.TAVILY_API_KEY.trim();
  }
  if (process.env.SEARCH_API_KEY && process.env.SEARCH_API_KEY.trim().length > 5) {
    return process.env.SEARCH_API_KEY.trim();
  }
  return "";
}

export class TavilyAdapter implements DiscoveryAdapter {
  metadata = TAVILY_PROVIDER_METADATA;

  isConfigured(config: Record<string, unknown>): boolean {
    const key = getTavilyApiKey(config);
    return key.length > 5;
  }

  /**
   * Generates bounded, high-intent queries from the saved operating rules and keywords.
   */
  generateQueries(query: DiscoveryQuery): Array<{ queryText: string; city: string; state: string; keyword: string }> {
    const plan = buildQueryPlan({
      keywords: query.keywords,
      states: query.states,
      cities: query.cities,
      businessType: query.rule?.businessType,
      subNiche: query.rule?.discovery?.subNiche,
      negativeKeywords: query.rule?.discovery?.negativeKeywords,
    });
    if (plan.length === 0) return [];

    const maxQueries = Math.min(Math.max(Math.ceil((query.limit || 25) / 5), 3), 6);
    const offset = Math.abs(query.queryOffset ?? 0) % plan.length;

    const selected: typeof plan = [];
    for (let i = 0; i < maxQueries; i++) {
      selected.push(plan[(offset + i) % plan.length]!);
    }
    return selected;
  }

  async discover(query: DiscoveryQuery, config: Record<string, unknown>): Promise<DiscoveredCandidate[]> {
    const customKey = (query.rule?.discovery as any)?.tavilyApiKey?.trim();
    const apiKey = customKey && customKey.length > 5 ? customKey : getTavilyApiKey(config);

    const plan = buildQueryPlan({
      keywords: query.keywords,
      states: query.states,
      cities: query.cities,
      businessType: query.rule?.businessType,
      subNiche: query.rule?.discovery?.subNiche,
      negativeKeywords: query.rule?.discovery?.negativeKeywords,
    });
    if (plan.length === 0) return [];

    // Card-free automatic fallback if Tavily key is missing
    if (!apiKey) {
      console.warn("[Discovery] Tavily API key missing — using free DuckDuckGo fallback.");
      return runDuckDuckGoFallback(plan, {
        limit: query.limit,
        excludeDomains: query.excludeDomains,
        negativeKeywords: query.rule?.discovery?.negativeKeywords,
        businessType: query.rule?.businessType,
      });
    }

    const candidates: DiscoveredCandidate[] = [];
    // Seed seenDomains with existing database domains so previously acquired leads are NEVER re-added
    const seenDomains = new Set<string>(
      (query.excludeDomains ?? []).map((d) => d.toLowerCase().replace(/^www\./, ""))
    );

    const offset = Math.abs(query.queryOffset ?? 0) % plan.length;
    const batchSize = 3; // Gentle concurrency (3 at a time + inter-batch breathing room) avoids Tavily 429 burst limits
    const batchCap = seenDomains.size > 500 ? 22 : 14;
    const maxBatches = Math.min(Math.max(Math.ceil((query.limit || 25) / 6), 5), batchCap);
    let fatalError: SearchProviderError | null = null;
    let consecutiveRateLimits = 0;

    for (let batch = 0; batch < maxBatches; batch++) {
      if (candidates.length >= query.limit || fatalError) break;

      if (batch > 0) {
        await new Promise((r) => setTimeout(r, consecutiveRateLimits > 0 ? 2200 : 450));
      }

      const chunk: typeof plan = [];
      for (let i = 0; i < batchSize; i++) {
        const idx = (offset + batch * batchSize + i) % plan.length;
        chunk.push(plan[idx]!);
      }

      const runWithRetry = async (q: typeof plan[number], qIdx: number): Promise<DiscoveredCandidate[]> => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            return await runPlannedQuery(q, apiKey, {
              maxResults: 20,
              seenDomains,
              excludeDomains: query.excludeDomains,
              excludeRotateOffset: offset + batch * batchSize + qIdx * 17,
              negativeKeywords: query.rule?.discovery?.negativeKeywords,
              subNiche: query.rule?.discovery?.subNiche,
              businessType: query.rule?.businessType,
              timeoutMs: 9000,
            });
          } catch (err: any) {
            if (err instanceof SearchProviderError && err.retryable && attempt === 0) {
              await new Promise((r) => setTimeout(r, 2500));
              continue;
            }
            throw err;
          }
        }
        return [];
      };

      const results = await Promise.allSettled(chunk.map((q, qIdx) => runWithRetry(q, qIdx)));
      let batchHadRateLimit = false;

      for (const res of results) {
        if (res.status === "fulfilled") {
          for (const item of res.value) {
            if (candidates.length >= query.limit) break;
            candidates.push(item);
          }
        } else {
          const err = res.reason;
          if (err instanceof SearchProviderError && err.fatal) {
            fatalError = err;
            console.warn("[Tavily Discovery] Fatal quota/auth issue:", err.message);
            break;
          }
          if (err instanceof SearchProviderError && err.retryable) {
            batchHadRateLimit = true;
            console.warn("[Tavily Discovery] Transient rate limit (429), cooling down:", err.message);
          } else {
            console.warn("[Tavily Discovery] Query non-fatal failure:", err?.message || err);
          }
        }
      }

      consecutiveRateLimits = batchHadRateLimit ? consecutiveRateLimits + 1 : 0;
      if (consecutiveRateLimits >= 3) {
        console.warn("[Tavily Discovery] Repeated rate limits after cooldown; yielding collected candidates cleanly.");
        break;
      }

      // If we already have enough candidates to satisfy requested limit, don't execute next batch
      if (candidates.length >= query.limit) break;
    }

    // Only try DuckDuckGo fallback if Tavily returned 0 results without hitting a fatal credit/auth wall
    if (candidates.length === 0 && !fatalError) {
      const existingDomains = [
        ...(query.excludeDomains ?? []),
        ...Array.from(seenDomains),
      ];
      const fallbackCandidates = await runDuckDuckGoFallback(plan, {
        limit: query.limit,
        excludeDomains: existingDomains,
        negativeKeywords: query.rule?.discovery?.negativeKeywords,
        businessType: query.rule?.businessType,
        queryOffset: offset,
      });
      candidates.push(...fallbackCandidates);
    }

    if (candidates.length === 0 && fatalError) {
      throw fatalError;
    }

    return candidates;
  }
}
