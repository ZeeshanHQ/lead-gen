import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  companies,
  contacts,
  emailActivities,
  emailCampaigns,
  emailSequenceEnrollments,
  exclusions,
  markets,
  type ReplySentiment,
} from "../db/schema";
import { audit } from "./audit";
import {
  addEmailOrDomainToInstantlyBlocklist,
  addLeadToInstantlyCampaign,
  createInstantlyCampaign,
  getInstantlyCampaignAnalytics,
  isInstantlyConfigured,
  listInstantlyAccounts,
  listInstantlyCampaigns,
  listInstantlyEmails,
  pauseOrRemoveInstantlyLead,
  replyToInstantlyEmail,
  setInstantlyCampaignState,
  type InstantlyAccount,
  type InstantlyCampaign,
} from "../integrations/instantly";
import { verifyEmailDeliverability } from "../integrations/millionverifier";

export function classifyReplySentiment(
  rawText: string,
  opts?: { isAutoReply?: boolean | number | null; aiInterestValue?: number | null }
): ReplySentiment {
  const text = (rawText || "").toLowerCase().trim();
  if (!text) return opts?.aiInterestValue && opts.aiInterestValue > 0 ? "POSITIVE" : "QUESTION";

  if (
    /\b(mailer-daemon|delivery subsystem|undeliverable|address not found|550 5\.1\.1|mailbox unavailable|user unknown|bounce)\b/i.test(
      text
    )
  ) {
    return "BOUNCE";
  }

  if (
    /\b(unsubscribe|remove me|take me off|stop emailing|do not contact|opt out|dont email|don't email|leave me alone|spam)\b/i.test(
      text
    )
  ) {
    return "UNSUBSCRIBE";
  }

  if (
    opts?.isAutoReply ||
    /\b(out of office|ooo|automatic reply|auto-reply|on vacation|away from my desk)\b/i.test(text)
  ) {
    return "NOT_NOW";
  }

  if (
    /\b(not interested|no thank|no thanks|not now|pass for now|not a fit|already have someone|we're good|we are good|next quarter|check back later|too busy)\b/i.test(
      text
    )
  ) {
    return "NOT_NOW";
  }

  if (
    /\b(interested|yes|sure|sounds good|send me|more info|let's talk|lets talk|call me|book|schedule|calendly|meeting|demo|pricing|cost|how much|tell me more|works for me)\b/i.test(
      text
    ) ||
    (opts?.aiInterestValue !== undefined && opts?.aiInterestValue !== null && opts.aiInterestValue >= 1)
  ) {
    return "POSITIVE";
  }

  if (text.includes("?") || /\b(what|how|when|who|where|which|explain|clarify)\b/i.test(text)) {
    return "QUESTION";
  }

  return "POSITIVE";
}

function extractPlainEmailText(body: unknown, preview?: string | null): string {
  if (typeof body === "string") return body.trim();
  if (body && typeof body === "object") {
    const rec = body as Record<string, unknown>;
    if (typeof rec.text === "string" && rec.text.trim()) return rec.text.trim();
    if (typeof rec.html === "string" && rec.html.trim()) {
      return rec.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    }
  }
  return (preview || "").trim();
}

export async function getEmailCommandCenterData(
  db: Db,
  marketId: string,
  opts: { remote?: boolean } = {}
) {
  const configured = isInstantlyConfigured();
  const fetchRemote = configured && opts.remote !== false;

  const [dbCampaigns, enrollments, marketRow, allExclusions] = await Promise.all([
    db
      .select()
      .from(emailCampaigns)
      .where(eq(emailCampaigns.marketId, marketId))
      .orderBy(desc(emailCampaigns.createdAt)),
    db
      .select({
        enrollment: emailSequenceEnrollments,
        companyName: companies.name,
        companyWebsite: companies.website,
        companyPhone: companies.phoneDisplay,
        companyCity: companies.city,
        companyState: companies.state,
        companyStatus: companies.status,
      })
      .from(emailSequenceEnrollments)
      .innerJoin(companies, eq(emailSequenceEnrollments.companyId, companies.id))
      .where(eq(emailSequenceEnrollments.marketId, marketId))
      .orderBy(desc(emailSequenceEnrollments.lastEventAt), desc(emailSequenceEnrollments.enrolledAt))
      .limit(200),
    db.select().from(markets).where(eq(markets.id, marketId)).limit(1),
    db.select({ kind: exclusions.kind, value: exclusions.value }).from(exclusions),
  ]);

  let accounts: InstantlyAccount[] = [];
  let remoteCampaigns: InstantlyCampaign[] = [];
  let remoteError: string | null = null;

  if (fetchRemote) {
    try {
      const [accRes, campRes] = await Promise.allSettled([
        listInstantlyAccounts(50),
        listInstantlyCampaigns(50),
      ]);
      if (accRes.status === "fulfilled") accounts = accRes.value;
      if (campRes.status === "fulfilled") remoteCampaigns = campRes.value;
      if (accRes.status === "rejected" && campRes.status === "rejected") {
        remoteError = accRes.reason?.message || "Failed to reach Instantly API v2";
      }
    } catch (err: any) {
      remoteError = err?.message || "Failed to query Instantly workspace";
    }
  }

  // Count verified enrollable leads in this market not yet enrolled in any campaign
  const excludedSet = new Set(allExclusions.map((e) => e.value.toLowerCase()));
  const enrolledEmails = new Set(enrollments.map((e) => e.enrollment.recipientEmail.toLowerCase()));

  const readyRows = await db
    .select({
      companyId: companies.id,
      companyDomain: companies.domain,
      email: contacts.email,
    })
    .from(companies)
    .innerJoin(contacts, eq(contacts.companyId, companies.id))
    .where(
      and(
        eq(companies.marketId, marketId),
        inArray(companies.status, ["APPROVED", "SYNCED", "CALLING", "CONNECTED", "PAIN_FOUND", "NURTURE"])
      )
    );

  const enrollableCompanyIds = new Set<string>();
  for (const r of readyRows) {
    const email = (r.email || "").trim().toLowerCase();
    const domain = (r.companyDomain || "").trim().toLowerCase();
    if (!email || !email.includes("@")) continue;
    if (/no-reply|noreply|example\.com|test@/i.test(email)) continue;
    if (excludedSet.has(email) || (domain && excludedSet.has(domain))) continue;
    if (enrolledEmails.has(email)) continue;
    enrollableCompanyIds.add(r.companyId);
  }

  const hotReplies = enrollments.filter((e) => e.enrollment.needsOwnerReply);

  return {
    configured,
    remoteError,
    market: marketRow[0] || null,
    accounts,
    remoteCampaigns,
    campaigns: dbCampaigns,
    enrollments: enrollments.map((row) => ({
      ...row.enrollment,
      companyName: row.companyName,
      companyWebsite: row.companyWebsite,
      companyPhone: row.companyPhone,
      companyCity: row.companyCity,
      companyState: row.companyState,
      companyStatus: row.companyStatus,
    })),
    hotReplies: hotReplies.map((row) => ({
      ...row.enrollment,
      companyName: row.companyName,
      companyWebsite: row.companyWebsite,
      companyPhone: row.companyPhone,
      companyCity: row.companyCity,
      companyState: row.companyState,
      companyStatus: row.companyStatus,
    })),
    enrollableCount: enrollableCompanyIds.size,
  };
}

export async function getEmailHotReplyCount(db: Db, marketId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(emailSequenceEnrollments)
    .where(
      and(
        eq(emailSequenceEnrollments.marketId, marketId),
        eq(emailSequenceEnrollments.needsOwnerReply, true)
      )
    );
  return Number(row?.n ?? 0);
}

export interface EmailAnalytics {
  totals: {
    campaigns: number;
    enrolled: number;
    sent: number;
    opens: number;
    replies: number;
    positive: number;
    bounces: number;
    booked: number;
    unsubscribed: number;
    hotBoosted: number;
    humanReplied: number;
    awaitingHuman: number;
  };
  statusCounts: Array<{ status: string; count: number }>;
  sentimentCounts: Array<{ sentiment: string; count: number }>;
  angles: Array<{
    angle: string;
    enrolled: number;
    replied: number;
    positive: number;
    booked: number;
  }>;
  campaigns: Array<{
    id: string;
    name: string;
    status: string;
    offerAngle: string | null;
    sent: number;
    opens: number;
    replies: number;
    positive: number;
    bounces: number;
  }>;
  daily: Array<{ day: string; outbound: number; inbound: number }>;
}

/** Zero-hallucination email analytics: every number comes from the database for the active niche. */
export async function getEmailAnalytics(db: Db, marketId: string): Promise<EmailAnalytics> {
  const [campaignRows, statusRows, sentimentRows, angleRows, totalsRow, dailyRows] = await Promise.all([
    db.select().from(emailCampaigns).where(eq(emailCampaigns.marketId, marketId)),
    db
      .select({ status: emailSequenceEnrollments.status, count: sql<number>`count(*)::int` })
      .from(emailSequenceEnrollments)
      .where(eq(emailSequenceEnrollments.marketId, marketId))
      .groupBy(emailSequenceEnrollments.status),
    db
      .select({
        sentiment: emailSequenceEnrollments.replySentiment,
        count: sql<number>`count(*)::int`,
      })
      .from(emailSequenceEnrollments)
      .where(
        and(
          eq(emailSequenceEnrollments.marketId, marketId),
          sql`${emailSequenceEnrollments.replySentiment} <> 'NONE'`
        )
      )
      .groupBy(emailSequenceEnrollments.replySentiment),
    db
      .select({
        angle: sql<string>`coalesce(nullif(${emailSequenceEnrollments.offerAngle}, ''), 'Default Angle')`,
        enrolled: sql<number>`count(*)::int`,
        replied: sql<number>`count(*) filter (where ${emailSequenceEnrollments.replySentiment} <> 'NONE')::int`,
        positive: sql<number>`count(*) filter (where ${emailSequenceEnrollments.replySentiment} in ('POSITIVE','QUESTION'))::int`,
        booked: sql<number>`count(*) filter (where ${emailSequenceEnrollments.status} = 'BOOKED')::int`,
      })
      .from(emailSequenceEnrollments)
      .where(eq(emailSequenceEnrollments.marketId, marketId))
      .groupBy(sql`coalesce(nullif(${emailSequenceEnrollments.offerAngle}, ''), 'Default Angle')`),
    db
      .select({
        enrolled: sql<number>`count(*)::int`,
        hotBoosted: sql<number>`count(*) filter (where ${emailSequenceEnrollments.isHotBoosted})::int`,
        humanReplied: sql<number>`count(*) filter (where ${emailSequenceEnrollments.humanRepliedAt} is not null)::int`,
        awaitingHuman: sql<number>`count(*) filter (where ${emailSequenceEnrollments.needsOwnerReply})::int`,
      })
      .from(emailSequenceEnrollments)
      .where(eq(emailSequenceEnrollments.marketId, marketId)),
    db.execute(sql`
      SELECT to_char(date_trunc('day', ea.created_at), 'YYYY-MM-DD') AS day,
             count(*) FILTER (WHERE ea.direction = 'OUTBOUND')::int AS outbound,
             count(*) FILTER (WHERE ea.direction = 'INBOUND')::int AS inbound
      FROM email_activities ea
      JOIN email_campaigns ec ON ec.id = ea.campaign_id
      WHERE ec.market_id = ${marketId}
        AND ea.created_at >= now() - interval '14 days'
      GROUP BY 1
      ORDER BY 1
    `),
  ]);

  const statusCounts = statusRows.map((r) => ({ status: r.status, count: Number(r.count) }));
  const countOf = (s: string) => statusCounts.find((x) => x.status === s)?.count ?? 0;
  const sentimentCounts = sentimentRows.map((r) => ({
    sentiment: r.sentiment,
    count: Number(r.count),
  }));
  const sentOf = (s: string) => sentimentCounts.find((x) => x.sentiment === s)?.count ?? 0;
  const t = totalsRow[0];

  const rawDaily = ((dailyRows as any)?.rows ?? dailyRows ?? []) as Array<{
    day: string;
    outbound: number;
    inbound: number;
  }>;
  const dailyMap = new Map(rawDaily.map((r) => [r.day, r]));
  const daily: EmailAnalytics["daily"] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    const hit = dailyMap.get(d);
    daily.push({ day: d, outbound: Number(hit?.outbound ?? 0), inbound: Number(hit?.inbound ?? 0) });
  }

  return {
    totals: {
      campaigns: campaignRows.length,
      enrolled: Number(t?.enrolled ?? 0),
      sent: campaignRows.reduce((a, c) => a + c.sentCount, 0),
      opens: campaignRows.reduce((a, c) => a + c.openCount, 0),
      replies: campaignRows.reduce((a, c) => a + c.replyCount, 0),
      positive: sentOf("POSITIVE") + sentOf("QUESTION"),
      bounces: campaignRows.reduce((a, c) => a + c.bounceCount, 0),
      booked: countOf("BOOKED"),
      unsubscribed: countOf("UNSUBSCRIBED"),
      hotBoosted: Number(t?.hotBoosted ?? 0),
      humanReplied: Number(t?.humanReplied ?? 0),
      awaitingHuman: Number(t?.awaitingHuman ?? 0),
    },
    statusCounts,
    sentimentCounts,
    angles: angleRows
      .map((r) => ({
        angle: r.angle,
        enrolled: Number(r.enrolled),
        replied: Number(r.replied),
        positive: Number(r.positive),
        booked: Number(r.booked),
      }))
      .sort((a, b) => b.positive - a.positive || b.enrolled - a.enrolled),
    campaigns: campaignRows.map((c) => ({
      id: c.id,
      name: c.name,
      status: c.status,
      offerAngle: c.offerAngle,
      sent: c.sentCount,
      opens: c.openCount,
      replies: c.replyCount,
      positive: c.positiveReplyCount,
      bounces: c.bounceCount,
    })),
    daily,
  };
}

export async function createOrLinkNicheCampaign(
  db: Db,
  opts: {
    marketId: string;
    name: string;
    instantlyCampaignId?: string | null;
    offerAngle?: string | null;
    leadMagnet?: string | null;
    dailyLimit?: number;
    actor: string;
  }
) {
  let remoteId = (opts.instantlyCampaignId || "").trim();
  let campaignName = opts.name.trim();

  if (!remoteId) {
    const accounts = await listInstantlyAccounts(50).catch(() => []);
    const activeEmails = accounts.map((a) => a.email).filter(Boolean);
    const created = await createInstantlyCampaign({
      name: campaignName,
      dailyLimit: opts.dailyLimit ?? 30,
      emailList: activeEmails,
    });
    if (!created?.id) {
      throw new Error("Instantly API did not return a campaign ID.");
    }
    remoteId = created.id;
    campaignName = created.name || campaignName;
  }

  const [saved] = await db
    .insert(emailCampaigns)
    .values({
      marketId: opts.marketId,
      name: campaignName,
      instantlyCampaignId: remoteId,
      offerAngle: opts.offerAngle?.trim() || null,
      leadMagnet: opts.leadMagnet?.trim() || null,
      dailyLimit: opts.dailyLimit ?? 30,
      status: "ACTIVE",
      createdBy: opts.actor,
      config: {},
    })
    .onConflictDoUpdate({
      target: emailCampaigns.instantlyCampaignId,
      set: {
        marketId: opts.marketId,
        name: campaignName,
        offerAngle: opts.offerAngle?.trim() || null,
        leadMagnet: opts.leadMagnet?.trim() || null,
        dailyLimit: opts.dailyLimit ?? 30,
        updatedAt: new Date(),
      },
    })
    .returning();
  if (!saved) {
    throw new Error("Failed to persist niche campaign mapping.");
  }

  await audit(db, {
    actor: opts.actor,
    action: "email_campaign.linked",
    entityType: "email_campaign",
    entityId: saved.id,
    newValue: {
      marketId: opts.marketId,
      instantlyCampaignId: remoteId,
      name: campaignName,
      offerAngle: opts.offerAngle || null,
    },
  });

  return saved;
}

export async function toggleEmailCampaignStatus(
  db: Db,
  opts: { campaignId: string; marketId: string; targetState: "ACTIVE" | "PAUSED"; actor: string }
) {
  const [camp] = await db
    .select()
    .from(emailCampaigns)
    .where(and(eq(emailCampaigns.id, opts.campaignId), eq(emailCampaigns.marketId, opts.marketId)))
    .limit(1);
  if (!camp) throw new Error("Campaign not found for active niche.");

  if (isInstantlyConfigured()) {
    await setInstantlyCampaignState(
      camp.instantlyCampaignId,
      opts.targetState === "ACTIVE" ? "activate" : "pause"
    );
  }

  const [updated] = await db
    .update(emailCampaigns)
    .set({ status: opts.targetState, updatedAt: new Date() })
    .where(eq(emailCampaigns.id, camp.id))
    .returning();
  if (!updated) {
    throw new Error("Failed to update campaign status.");
  }

  await audit(db, {
    actor: opts.actor,
    action: "email_campaign.state_changed",
    entityType: "email_campaign",
    entityId: camp.id,
    oldValue: { status: camp.status },
    newValue: { status: opts.targetState },
  });

  return updated;
}

export async function enrollVerifiedMarketLeads(
  db: Db,
  opts: {
    marketId: string;
    campaignId: string;
    actor: string;
    limit?: number;
  }
): Promise<{ enrolledCount: number; skippedCount: number; errors: string[] }> {
  if (!isInstantlyConfigured()) {
    throw new Error("INSTANTLY_API_KEY is missing on the server.");
  }

  const [camp] = await db
    .select()
    .from(emailCampaigns)
    .where(and(eq(emailCampaigns.id, opts.campaignId), eq(emailCampaigns.marketId, opts.marketId)))
    .limit(1);
  if (!camp) throw new Error("Selected campaign does not belong to the active niche.");

  const [marketRow] = await db.select().from(markets).where(eq(markets.id, opts.marketId)).limit(1);
  const maxBatch = Math.min(Math.max(opts.limit ?? 50, 1), 150);

  const [candidateContacts, existingExclusions, existingEnrollments] = await Promise.all([
    db
      .select({
        companyId: companies.id,
        companyName: companies.name,
        companyWebsite: companies.website,
        companyDomain: companies.domain,
        companyPhone: companies.phoneDisplay,
        companyCity: companies.city,
        companyState: companies.state,
        contactId: contacts.id,
        contactName: contacts.name,
        contactTitle: contacts.title,
        email: contacts.email,
      })
      .from(companies)
      .innerJoin(contacts, eq(contacts.companyId, companies.id))
      .where(
        and(
          eq(companies.marketId, opts.marketId),
          inArray(companies.status, ["APPROVED", "SYNCED", "CALLING", "CONNECTED", "PAIN_FOUND", "NURTURE"])
        )
      )
      .orderBy(desc(companies.updatedAt))
      .limit(500),
    db.select({ kind: exclusions.kind, value: exclusions.value }).from(exclusions),
    db
      .select({ recipientEmail: emailSequenceEnrollments.recipientEmail })
      .from(emailSequenceEnrollments)
      .where(eq(emailSequenceEnrollments.campaignId, camp.id)),
  ]);

  const excludedSet = new Set(existingExclusions.map((e) => e.value.toLowerCase()));
  const enrolledEmailSet = new Set(existingEnrollments.map((e) => e.recipientEmail.toLowerCase()));
  const pickedCompanyIds = new Set<string>();

  const toEnroll: typeof candidateContacts = [];
  let skippedCount = 0;

  for (const row of candidateContacts) {
    if (toEnroll.length >= maxBatch) break;
    const cleanEmail = (row.email || "").trim().toLowerCase();
    const cleanDomain = (row.companyDomain || "").trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      skippedCount++;
      continue;
    }
    if (/no-reply|noreply|donotreply|example\.com/i.test(cleanEmail)) {
      skippedCount++;
      continue;
    }
    if (excludedSet.has(cleanEmail) || (cleanDomain && excludedSet.has(cleanDomain))) {
      skippedCount++;
      continue;
    }
    if (enrolledEmailSet.has(cleanEmail) || pickedCompanyIds.has(row.companyId)) {
      skippedCount++;
      continue;
    }

    enrolledEmailSet.add(cleanEmail);
    pickedCompanyIds.add(row.companyId);
    toEnroll.push(row);
  }

  let enrolledCount = 0;
  const errors: string[] = [];

  for (const item of toEnroll) {
    const cleanEmail = item.email!.trim().toLowerCase();
    const mv = await verifyEmailDeliverability(cleanEmail);
    if (mv.checked && !mv.deliverable) {
      skippedCount++;
      continue;
    }
    const parts = (item.contactName || "").trim().split(/\s+/);
    const firstName = parts[0] || undefined;
    const lastName = parts.length > 1 ? parts.slice(1).join(" ") : undefined;

    try {
      const leadRes = await addLeadToInstantlyCampaign({
        campaignId: camp.instantlyCampaignId,
        email: cleanEmail,
        firstName,
        lastName,
        companyName: item.companyName,
        website: item.companyWebsite,
        phone: item.companyPhone,
        customVariables: {
          company_name: item.companyName,
          city: item.companyCity || "",
          state: item.companyState || "",
          niche: marketRow?.name || "",
          offer_angle: camp.offerAngle || "",
          lead_magnet: camp.leadMagnet || "",
          contact_title: item.contactTitle || "",
        },
      });

      const [enr] = await db
        .insert(emailSequenceEnrollments)
        .values({
          marketId: opts.marketId,
          companyId: item.companyId,
          contactId: item.contactId,
          campaignId: camp.id,
          instantlyCampaignId: camp.instantlyCampaignId,
          instantlyLeadId: leadRes?.id || null,
          recipientEmail: cleanEmail,
          recipientName: item.contactName || item.companyName,
          offerAngle: camp.offerAngle || null,
          enrolledBy: opts.actor,
          status: "ACTIVE",
          lastEventAt: new Date(),
        })
        .onConflictDoNothing()
        .returning({ id: emailSequenceEnrollments.id });

      await db.insert(emailActivities).values({
        companyId: item.companyId,
        contactId: item.contactId,
        campaignId: camp.id,
        enrollmentId: enr?.id || null,
        recipientEmail: cleanEmail,
        recipientName: item.contactName || item.companyName,
        templateKey: camp.offerAngle || "instantly_sequence",
        subject: `[Instantly] ${camp.name}`,
        bodyText: `Enrolled into Instantly campaign "${camp.name}" (${camp.offerAngle || "Default Angle"})`,
        sentAt: new Date(),
        actor: opts.actor,
        status: "SENT",
        direction: "OUTBOUND",
      });

      enrolledCount++;
      // Gentle rate-limit pacing between single lead creates
      if (toEnroll.length > 5) {
        await new Promise((r) => setTimeout(r, 90));
      }
    } catch (err: any) {
      errors.push(`${cleanEmail}: ${err?.message || "enroll failed"}`);
    }
  }

  if (enrolledCount > 0) {
    await audit(db, {
      actor: opts.actor,
      action: "email_sequence.bulk_enrolled",
      entityType: "email_campaign",
      entityId: camp.id,
      newValue: {
        marketId: opts.marketId,
        campaignName: camp.name,
        enrolledCount,
        skippedCount,
      },
    });
  }

  return { enrolledCount, skippedCount, errors };
}

/**
 * Calling-First Smart Router helper:
 * When a cold caller logs NO_ANSWER on a lead that has a valid email, automatically
 * enroll it into the niche's active Instantly follow-up campaign (if one exists & is ACTIVE).
 */
export async function enrollSingleLeadIfNicheHasActiveCampaign(
  db: Db,
  opts: { marketId: string; companyId: string; actor: string }
): Promise<boolean> {
  if (!isInstantlyConfigured()) return false;

  const [camp] = await db
    .select()
    .from(emailCampaigns)
    .where(and(eq(emailCampaigns.marketId, opts.marketId), eq(emailCampaigns.status, "ACTIVE")))
    .orderBy(desc(emailCampaigns.createdAt))
    .limit(1);
  if (!camp) return false;

  const [companyRow] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, opts.companyId))
    .limit(1);
  if (!companyRow) return false;

  const contactRows = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.companyId, opts.companyId), eq(contacts.status, "ACTIVE")));
  const validContact = contactRows.find(
    (c) => c.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email.trim()) && !/no-reply|noreply/i.test(c.email)
  );
  if (!validContact?.email) return false;

  const cleanEmail = validContact.email.trim().toLowerCase();
  const mv = await verifyEmailDeliverability(cleanEmail);
  if (mv.checked && !mv.deliverable) return false;
  const [alreadyEnrolled] = await db
    .select({ id: emailSequenceEnrollments.id })
    .from(emailSequenceEnrollments)
    .where(
      and(
        eq(emailSequenceEnrollments.campaignId, camp.id),
        ilike(emailSequenceEnrollments.recipientEmail, cleanEmail)
      )
    )
    .limit(1);
  if (alreadyEnrolled) return false;

  const exclRows = await db.select({ value: exclusions.value }).from(exclusions);
  const exclSet = new Set(exclRows.map((e) => e.value.toLowerCase()));
  if (exclSet.has(cleanEmail) || (companyRow.domain && exclSet.has(companyRow.domain.toLowerCase()))) {
    return false;
  }

  const parts = (validContact.name || "").trim().split(/\s+/);
  const leadRes = await addLeadToInstantlyCampaign({
    campaignId: camp.instantlyCampaignId,
    email: cleanEmail,
    firstName: parts[0] || undefined,
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : undefined,
    companyName: companyRow.name,
    website: companyRow.website,
    phone: companyRow.phoneDisplay,
    customVariables: {
      company_name: companyRow.name,
      city: companyRow.city || "",
      state: companyRow.state || "",
      offer_angle: camp.offerAngle || "",
      lead_magnet: camp.leadMagnet || "",
    },
  });

  await db
    .insert(emailSequenceEnrollments)
    .values({
      marketId: opts.marketId,
      companyId: opts.companyId,
      contactId: validContact.id,
      campaignId: camp.id,
      instantlyCampaignId: camp.instantlyCampaignId,
      instantlyLeadId: leadRes?.id || null,
      recipientEmail: cleanEmail,
      recipientName: validContact.name || companyRow.name,
      offerAngle: camp.offerAngle || null,
      enrolledBy: opts.actor,
      status: "ACTIVE",
      lastEventAt: new Date(),
    })
    .onConflictDoNothing();

  return true;
}

/**
 * Polls Instantly API v2 for campaign stats + received replies across all mapped campaigns,
 * immediately auto-pausing ANY prospect who replies and routing Positive/Question replies
 * to the Owner Hot Replies Inbox. Safe to invoke from cron/UI every 3–5 minutes.
 */
export async function syncInstantlyWorkspaceState(
  db: Db,
  opts: { marketId?: string | null; actor?: string } = {}
): Promise<{
  syncedCampaigns: number;
  repliesProcessed: number;
  sequencesPaused: number;
  dncAdded: number;
}> {
  if (!isInstantlyConfigured()) {
    return { syncedCampaigns: 0, repliesProcessed: 0, sequencesPaused: 0, dncAdded: 0 };
  }

  const actor = opts.actor || "Instantly Sync Worker";
  const campaigns = opts.marketId
    ? await db.select().from(emailCampaigns).where(eq(emailCampaigns.marketId, opts.marketId))
    : await db.select().from(emailCampaigns);

  const campaignByInstantlyId = new Map(campaigns.map((c) => [c.instantlyCampaignId, c]));

  let syncedCampaigns = 0;
  let repliesProcessed = 0;
  let sequencesPaused = 0;
  let dncAdded = 0;

  // 1. Sync aggregate campaign analytics cleanly
  try {
    const analytics = await getInstantlyCampaignAnalytics();
    for (const stat of analytics) {
      if (!stat.campaign_id) continue;
      const localCamp = campaignByInstantlyId.get(stat.campaign_id);
      if (!localCamp) continue;
      await db
        .update(emailCampaigns)
        .set({
          sentCount: Number(stat.emails_sent_count ?? localCamp.sentCount ?? 0),
          openCount: Number(stat.open_count ?? localCamp.openCount ?? 0),
          replyCount: Number(stat.reply_count ?? localCamp.replyCount ?? 0),
          bounceCount: Number(stat.bounced_count ?? localCamp.bounceCount ?? 0),
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(emailCampaigns.id, localCamp.id));
      syncedCampaigns++;
    }
  } catch {
    // Non-fatal: continue polling replies
  }

  // 2. Poll received replies and enforce immediate auto-pause + Hot Replies routing
  const receivedEmails = await listInstantlyEmails({ emailType: "received", limit: 60 }).catch(() => []);
  for (const emailRec of receivedEmails) {
    if (emailRec.ue_type !== 2 && !emailRec.from_address_email) continue;
    const prospectEmail = (emailRec.lead || emailRec.from_address_email || "").trim().toLowerCase();
    if (!prospectEmail || !prospectEmail.includes("@")) continue;

    // Skip if already processed
    const [alreadyLogged] = await db
      .select({ id: emailActivities.id })
      .from(emailActivities)
      .where(eq(emailActivities.instantlyEmailId, emailRec.id))
      .limit(1);
    if (alreadyLogged) continue;

    // Locate matching enrollment (by email + campaign if present)
    const enrollmentRows = await db
      .select()
      .from(emailSequenceEnrollments)
      .where(
        emailRec.campaign_id
          ? and(
              ilike(emailSequenceEnrollments.recipientEmail, prospectEmail),
              eq(emailSequenceEnrollments.instantlyCampaignId, emailRec.campaign_id)
            )
          : ilike(emailSequenceEnrollments.recipientEmail, prospectEmail)
      )
      .limit(5);

    const matchedEnr = enrollmentRows[0] || null;
    const plainReply = extractPlainEmailText(emailRec.body, emailRec.content_preview);
    const sentiment = classifyReplySentiment(plainReply, {
      isAutoReply: emailRec.is_auto_reply,
      aiInterestValue: emailRec.ai_interest_value,
    });

    const eventAt = emailRec.timestamp_email ? new Date(emailRec.timestamp_email) : new Date();
    const isBounce = sentiment === "BOUNCE";
    const isUnsub = sentiment === "UNSUBSCRIBE";
    const isHot = sentiment === "POSITIVE" || sentiment === "QUESTION";

    if (matchedEnr) {
      const nextStatus = isBounce ? "BOUNCED" : isUnsub ? "UNSUBSCRIBED" : "PAUSED_REPLIED";
      const stopReason = isBounce ? "bounced" : isUnsub ? "dnc" : "replied";

      await pauseOrRemoveInstantlyLead({
        instantlyLeadId: matchedEnr.instantlyLeadId,
        campaignId: matchedEnr.instantlyCampaignId,
        email: prospectEmail,
        reason: isBounce ? "manual" : (stopReason as "replied" | "dnc"),
      }).catch(() => false);

      await db
        .update(emailSequenceEnrollments)
        .set({
          status: nextStatus,
          pausedAt: matchedEnr.pausedAt || new Date(),
          pauseReason: isBounce
            ? "Hard bounce detected"
            : isUnsub
            ? "Prospect unsubscribed / DNC"
            : `Auto-paused on prospect reply (${sentiment})`,
          replySentiment: sentiment,
          replyPreview: plainReply.slice(0, 1000),
          replyEmailId: emailRec.id,
          replyAccount: emailRec.eaccount || matchedEnr.replyAccount,
          replySubject: emailRec.subject || matchedEnr.replySubject,
          needsOwnerReply: isHot && !matchedEnr.humanRepliedAt,
          lastEventAt: eventAt,
          updatedAt: new Date(),
        })
        .where(eq(emailSequenceEnrollments.id, matchedEnr.id));

      sequencesPaused++;

      await db.insert(emailActivities).values({
        companyId: matchedEnr.companyId,
        contactId: matchedEnr.contactId,
        campaignId: matchedEnr.campaignId,
        enrollmentId: matchedEnr.id,
        instantlyEmailId: emailRec.id,
        recipientEmail: prospectEmail,
        recipientName: matchedEnr.recipientName,
        subject: emailRec.subject || "(Reply)",
        bodyText: plainReply || "[Reply received]",
        replyText: plainReply,
        repliedAt: eventAt,
        sentAt: eventAt,
        actor,
        status: isBounce ? "BOUNCED" : "REPLIED",
        direction: "INBOUND",
        sentiment,
      });

      if (isHot) {
        await db
          .update(emailCampaigns)
          .set({
            positiveReplyCount: sql`${emailCampaigns.positiveReplyCount} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(emailCampaigns.id, matchedEnr.campaignId));
      }

      if (isUnsub) {
        const domainPart = prospectEmail.split("@")[1] || "";
        await db
          .insert(exclusions)
          .values({
            kind: "email",
            value: prospectEmail,
            reason: "Instantly email unsubscribe / stop request",
          })
          .onConflictDoNothing();
        if (domainPart && !/^(gmail|yahoo|outlook|hotmail|icloud|aol)\.com$/i.test(domainPart)) {
          await db
            .insert(exclusions)
            .values({
              kind: "domain",
              value: domainPart,
              reason: "Instantly email unsubscribe / DNC",
            })
            .onConflictDoNothing();
          await addEmailOrDomainToInstantlyBlocklist(domainPart).catch(() => false);
        }
        await addEmailOrDomainToInstantlyBlocklist(prospectEmail).catch(() => false);
        dncAdded++;
      }

      repliesProcessed++;
    }
  }

  return { syncedCampaigns, repliesProcessed, sequencesPaused, dncAdded };
}

/**
 * Stops/pauses all QUEUED or ACTIVE email sequences for a lead (used automatically on
 * Calendly booking, manual DNC, or CRM opt-out).
 */
export async function pauseLeadSequencesByCompanyOrEmail(
  db: Db,
  opts: {
    companyId?: string | null;
    email?: string | null;
    reason: "booked" | "dnc" | "manual";
    note?: string;
    actor?: string;
  }
): Promise<number> {
  const conds = [];
  if (opts.companyId) conds.push(eq(emailSequenceEnrollments.companyId, opts.companyId));
  if (opts.email && opts.email.includes("@")) {
    conds.push(ilike(emailSequenceEnrollments.recipientEmail, opts.email.trim().toLowerCase()));
  }
  if (conds.length === 0) return 0;

  const activeEnrollments = await db
    .select()
    .from(emailSequenceEnrollments)
    .where(
      and(
        or(...conds),
        inArray(emailSequenceEnrollments.status, ["QUEUED", "ACTIVE"])
      )
    );

  if (activeEnrollments.length === 0) return 0;

  const nextStatus =
    opts.reason === "booked"
      ? "BOOKED"
      : opts.reason === "dnc"
      ? "UNSUBSCRIBED"
      : "PAUSED_REPLIED";

  const now = new Date();
  for (const enr of activeEnrollments) {
    if (isInstantlyConfigured()) {
      await pauseOrRemoveInstantlyLead({
        instantlyLeadId: enr.instantlyLeadId,
        campaignId: enr.instantlyCampaignId,
        email: enr.recipientEmail,
        reason: opts.reason,
      }).catch(() => false);
    }

    await db
      .update(emailSequenceEnrollments)
      .set({
        status: nextStatus,
        pausedAt: now,
        pauseReason:
          opts.note ||
          (opts.reason === "booked"
            ? "Auto-stopped: Calendly meeting booked"
            : opts.reason === "dnc"
            ? "Stopped: Added to Global DNC"
            : "Manually paused"),
        needsOwnerReply: false,
        updatedAt: now,
      })
      .where(eq(emailSequenceEnrollments.id, enr.id));
  }

  await audit(db, {
    actor: opts.actor || "System Automation",
    action: "email_sequence.auto_stopped",
    entityType: "company",
    entityId: opts.companyId || activeEnrollments[0]!.companyId,
    companyId: opts.companyId || activeEnrollments[0]!.companyId,
    newValue: {
      reason: opts.reason,
      count: activeEnrollments.length,
    },
  });

  return activeEnrollments.length;
}

export async function sendHumanHotReply(
  db: Db,
  opts: {
    enrollmentId: string;
    marketId: string;
    replyText: string;
    actor: string;
  }
): Promise<{ sentViaInstantly: boolean }> {
  const cleanBody = opts.replyText.trim();
  if (!cleanBody) throw new Error("Reply message cannot be empty.");

  const [enr] = await db
    .select()
    .from(emailSequenceEnrollments)
    .where(
      and(
        eq(emailSequenceEnrollments.id, opts.enrollmentId),
        eq(emailSequenceEnrollments.marketId, opts.marketId)
      )
    )
    .limit(1);

  if (!enr) throw new Error("Hot reply thread not found in active niche.");

  let sentViaInstantly = false;
  if (isInstantlyConfigured() && enr.replyEmailId && enr.replyAccount) {
    await replyToInstantlyEmail({
      replyToUuid: enr.replyEmailId,
      eaccount: enr.replyAccount,
      subject: enr.replySubject || "Following up",
      bodyText: cleanBody,
    });
    sentViaInstantly = true;
  } else {
    throw new Error(
      "Instantly thread metadata (`replyEmailId` & sender mailbox) is missing — reply via Instantly Unibox or wait for live reply sync."
    );
  }

  const now = new Date();
  await db
    .update(emailSequenceEnrollments)
    .set({
      needsOwnerReply: false,
      humanRepliedAt: now,
      humanRepliedBy: opts.actor,
      lastEventAt: now,
      updatedAt: now,
    })
    .where(eq(emailSequenceEnrollments.id, enr.id));

  await db.insert(emailActivities).values({
    companyId: enr.companyId,
    contactId: enr.contactId,
    campaignId: enr.campaignId,
    enrollmentId: enr.id,
    recipientEmail: enr.recipientEmail,
    recipientName: enr.recipientName,
    subject: enr.replySubject ? `Re: ${enr.replySubject}` : "Human Follow-up",
    bodyText: cleanBody,
    sentAt: now,
    actor: opts.actor,
    status: "SENT",
    direction: "OUTBOUND",
    sentiment: enr.replySentiment,
  });

  await audit(db, {
    actor: opts.actor,
    action: "email.human_reply_sent",
    entityType: "company",
    entityId: enr.companyId,
    companyId: enr.companyId,
    newValue: {
      recipientEmail: enr.recipientEmail,
      enrollmentId: enr.id,
    },
  });

  return { sentViaInstantly };
}

export async function dismissHotReplyOrMarkDnc(
  db: Db,
  opts: {
    enrollmentId: string;
    marketId: string;
    mode: "resolve" | "dnc";
    actor: string;
  }
) {
  const [enr] = await db
    .select()
    .from(emailSequenceEnrollments)
    .where(
      and(
        eq(emailSequenceEnrollments.id, opts.enrollmentId),
        eq(emailSequenceEnrollments.marketId, opts.marketId)
      )
    )
    .limit(1);
  if (!enr) throw new Error("Enrollment not found in active niche.");

  if (opts.mode === "dnc") {
    const cleanEmail = enr.recipientEmail.trim().toLowerCase();
    const domain = cleanEmail.split("@")[1] || "";

    await db
      .insert(exclusions)
      .values({ kind: "email", value: cleanEmail, reason: "Owner Hot Replies 1-click DNC" })
      .onConflictDoNothing();
    if (domain && !/^(gmail|yahoo|outlook|hotmail|icloud|aol)\.com$/i.test(domain)) {
      await db
        .insert(exclusions)
        .values({ kind: "domain", value: domain, reason: "Owner Hot Replies 1-click DNC" })
        .onConflictDoNothing();
      await addEmailOrDomainToInstantlyBlocklist(domain).catch(() => false);
    }
    await addEmailOrDomainToInstantlyBlocklist(cleanEmail).catch(() => false);
    await pauseLeadSequencesByCompanyOrEmail(db, {
      companyId: enr.companyId,
      email: cleanEmail,
      reason: "dnc",
      note: "Blocked via Owner Hot Replies 1-click DNC",
      actor: opts.actor,
    });
  } else {
    await db
      .update(emailSequenceEnrollments)
      .set({ needsOwnerReply: false, updatedAt: new Date() })
      .where(eq(emailSequenceEnrollments.id, enr.id));
  }
}
