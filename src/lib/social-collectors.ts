import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { appToken, ebayApi, ebayConfigured } from "./ebay";
import { getCatalog, type IndexedCatalog } from "./catalog";
import { gradeScope } from "./price-history";
import { printKey } from "./prints";
import { parseImportPost, priceFromText } from "./reddit-import";
import { recentTrades, type TradePost } from "./reddit";
import { storeCanonicalSales, type StoredSaleCounts } from "./sales-ingest";
import type { CanonicalSale } from "./sales-adapters";
import { listConnectedAccounts, redditAppToken, redditConfigured } from "./social-accounts";
import { storeSocialFind } from "./social-finds";

/**
 * Social collectors (spec §36.4, Dan Dec 25 ~01:20am).
 *
 * One collector per source, polite by construction: small batches,
 * a delay between calls, and a wall (429/403/5xx) is recorded on the
 * run and backed off from — never hammer a walled source (eBay already
 * bot-walled the scanner twice; same lesson applies to X/Instagram).
 * Every run writes a row to `social_collector_runs`, so a dead
 * collector is obvious (the "never lose eyes" rule).
 *
 * Phase 1 collectors: reddit (mirror + official API when configured)
 * and eBay (connected accounts, Browse seller search on the existing
 * app token). Discord is already done (import pipeline, PR #70).
 * X / Instagram / Facebook have no automated collector in Phase 1 —
 * no free public read, no keys — and are covered by link-fed intake
 * (§36.5) until Phase 2 (§36.6).
 *
 * Watching IS collecting: a post that reads as a completed sale
 * (conservative sold marker + matched card + price) is recorded
 * through the slice-18 normalizer (`storeCanonicalSales`), deduped by
 * (source, source_item_id) like every other source. A mere listing is
 * a find, never a sale.
 */

export const SOCIAL_COLLECTOR_SUBREDDITS = ["pkmntcgtrades"] as const;
export const EBAY_COLLECTOR_MAX_ACCOUNTS_PER_RUN = 5;
export const EBAY_COLLECTOR_DELAY_MS = 1000;

export type CollectorRunStatus = "ok" | "failed" | "walled";

export type CollectorOutcome = {
  source: string;
  status: CollectorRunStatus;
  fetched: number;
  newFinds: number;
  matched: number;
  salesRecorded: number;
  error: string | null;
};

/** Pure: does this post read as a completed sale? Conservative on purpose. */
export function isSoldPost(title: string, body = ""): boolean {
  const text = `${title} ${body}`;
  if (/\[\s*sold\s*\]/i.test(text)) return true;
  if (/^\s*sold\b/i.test(title.trim())) return true;
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isWallError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /\b(429|403|401|503)\b/.test(message) || /rate limit|forbidden|bot/i.test(message);
}

export async function recordCollectorRun(
  source: string,
  outcome: Omit<CollectorOutcome, "source">,
  startedAt = new Date(),
): Promise<void> {
  try {
    await dbOne(
      `INSERT INTO social_collector_runs (source, started_at, finished_at, fetched, new_finds, matched, sales_recorded, error, status)
       VALUES ($1, $2, now(), $3, $4, $5, $6, $7, $8) RETURNING id`,
      [source, startedAt.toISOString(), outcome.fetched, outcome.newFinds, outcome.matched, outcome.salesRecorded, outcome.error, outcome.status],
    );
  } catch (error) {
    if (!isDbNotSetupError(error)) throw error;
  }
}

export type CollectorRunRow = {
  id: string;
  source: string;
  startedAt: string;
  finishedAt: string | null;
  fetched: number;
  newFinds: number;
  matched: number;
  salesRecorded: number;
  error: string | null;
  status: CollectorRunStatus;
};

export async function listRecentCollectorRuns(source: string, limit = 10): Promise<CollectorRunRow[]> {
  try {
    const rows = await dbQuery<{
      id: string;
      source: string;
      started_at: Date;
      finished_at: Date | null;
      fetched: number;
      new_finds: number;
      matched: number;
      sales_recorded: number;
      error: string | null;
      status: string;
    }>(
      `SELECT id::text AS id, source, started_at, finished_at, fetched, new_finds, matched, sales_recorded, error, status
        FROM social_collector_runs WHERE source = $1 ORDER BY started_at DESC LIMIT $2`,
      [source, limit],
    );
    return rows.map((row) => ({
      id: row.id,
      source: row.source,
      startedAt: row.started_at.toISOString(),
      finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
      fetched: row.fetched,
      newFinds: row.new_finds,
      matched: row.matched,
      salesRecorded: row.sales_recorded,
      error: row.error,
      status: row.status as CollectorRunStatus,
    }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Pure: a CanonicalSale for a social find that reads as a completed sale, plus the store args it needs. */
export function canonicalSaleFromSocial(
  source: "reddit" | "ebay",
  postId: string,
  url: string,
  title: string,
  priceCents: number,
  soldAt: string | null,
  match: { cardId: string; printSlug: string; kind: "raw" | "graded"; company: string | null; grade: string | null; certNumber: string | null; wear: string | null },
): { sale: CanonicalSale; printKeyValue: string; scope: string; cardId: string } {
  const scope = gradeScope(
    match.kind === "graded" ? { company: match.company ?? "", grade: match.grade ?? "" } : null,
  );
  return {
    sale: {
      itemId: `${source}:${postId}`,
      source,
      saleType: "FIXED_PRICE",
      hammerPriceCents: priceCents,
      buyerPremiumCents: null,
      allInPriceCents: priceCents,
      isGraded: match.kind === "graded",
      grader: match.company,
      grade: match.grade,
      conditionRaw: match.wear,
      certNumber: match.certNumber,
      certMissing: match.kind === "graded" && !match.certNumber,
      bidCount: null,
      soldAt,
      sourceUrl: url,
      listingTitleRaw: title.slice(0, 300),
      flags: [],
      tier: null,
      venue: null,
      paymentStatus: null,
      paymentConfirmed: null,
      isEstimate: false,
      verified: false,
    },
    printKeyValue: printKey(match.cardId, match.printSlug),
    scope,
    cardId: match.cardId,
  };
}

// ---------------------------------------------------------------------------
// Reddit
// ---------------------------------------------------------------------------

export type RedditCollectorDeps = {
  catalog?: IndexedCatalog;
  fetchPosts?: () => Promise<TradePost[]>;
  storeFind?: typeof storeSocialFind;
  recordSale?: (
    printKeyValue: string,
    scope: string,
    cardId: string,
    sales: CanonicalSale[],
  ) => Promise<StoredSaleCounts>;
};

/** Official Reddit API (free app, client-credentials) — the durable transport. */
export async function fetchRedditPostsViaApi(subreddit: string, limit = 25): Promise<TradePost[]> {
  const token = await redditAppToken();
  if (!token) throw new Error("Reddit app is not configured (REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET).");
  const response = await fetch(`https://oauth.reddit.com/r/${encodeURIComponent(subreddit)}/new?limit=${limit}`, {
    signal: AbortSignal.timeout(12_000),
    headers: { authorization: `Bearer ${token}`, "user-agent": "charsi/1.0" },
  });
  if (!response.ok) throw new Error(`reddit ${response.status}`);
  const payload = (await response.json()) as {
    data?: { children?: { data?: Record<string, unknown> }[] };
  };
  return (payload.data?.children ?? []).map((child) => {
    const record = child.data ?? {};
    const id = typeof record.id === "string" ? record.id : "";
    const title = typeof record.title === "string" ? record.title.slice(0, 300) : "";
    const permalink = typeof record.permalink === "string" ? record.permalink : "";
    return {
      id,
      title,
      author: typeof record.author === "string" ? record.author.slice(0, 40) : "",
      permalink: `https://www.reddit.com${permalink}`,
      created: typeof record.created_utc === "number" ? record.created_utc : 0,
      pictures: [],
      selftext: typeof record.selftext === "string" ? record.selftext.slice(0, 500) : "",
    } satisfies TradePost;
  });
}

/**
 * Reddit collector: one subreddit per run, up to 25 fresh posts. Uses
 * the official API when configured, else the existing mirror fetch
 * (`recentTrades`). Posts that match a card become finds; posts that
 * read as completed sales also become sales rows (watching IS
 * collecting). A wall is recorded, not retried in-run.
 */
export async function runRedditCollector(deps: RedditCollectorDeps = {}): Promise<CollectorOutcome> {
  const startedAt = new Date();
  const catalog = deps.catalog ?? getCatalog();
  const storeFind = deps.storeFind ?? storeSocialFind;
  const recordSale = deps.recordSale ?? storeCanonicalSales;
  const outcome: CollectorOutcome = {
    source: "reddit",
    status: "ok",
    fetched: 0,
    newFinds: 0,
    matched: 0,
    salesRecorded: 0,
    error: null,
  };
  try {
    const posts = deps.fetchPosts
      ? await deps.fetchPosts()
      : redditConfigured()
        ? await fetchRedditPostsViaApi(SOCIAL_COLLECTOR_SUBREDDITS[0])
        : await recentTrades();
    outcome.fetched = posts.length;
    for (const post of posts) {
      const parsed = parseImportPost(catalog, post);
      const match = parsed.matches[0];
      const priceCents = parsed.priceCents ?? priceFromText(`${post.title} ${post.selftext}`);
      const stored = await storeFind({
        source: "reddit",
        sourcePostId: post.id,
        sourceUrl: post.permalink,
        authorHandle: post.author,
        cardId: match?.cardId ?? null,
        title: post.title,
        priceCents,
        raw: {
          printSlug: match?.printSlug ?? "",
          kind: match?.kind ?? "raw",
          company: match?.company ?? null,
          grade: match?.grade ?? null,
          certNumber: parsed.attributes.certNumber,
          wear: parsed.attributes.wear,
          quantity: 1,
          photos: post.pictures,
        },
      }).catch(() => ({ find: null, isNew: false }));
      if (stored.isNew) {
        outcome.newFinds += 1;
        if (match) outcome.matched += 1;
      }
      // Sold signal: bracketed [SOLD] (or a title starting "sold") +
      // a matched card + a price. Anything less is a find, never a sale.
      if (match && priceCents != null && isSoldPost(post.title, post.selftext)) {
        const { sale, printKeyValue, scope, cardId } = canonicalSaleFromSocial("reddit", post.id, post.permalink, post.title, priceCents, post.created ? new Date(post.created * 1000).toISOString() : null, {
          cardId: match.cardId,
          printSlug: match.printSlug,
          kind: match.kind,
          company: match.company,
          grade: match.grade,
          certNumber: parsed.attributes.certNumber,
          wear: parsed.attributes.wear,
        });
        const stored2 = await recordSale(printKeyValue, scope, cardId, [sale]).catch(() => ({ stored: 0, dropped: 1, perSource: {} }));
        outcome.salesRecorded += stored2.stored;
      }
    }
  } catch (error) {
    outcome.status = isWallError(error) ? "walled" : "failed";
    outcome.error = error instanceof Error ? error.message.slice(0, 300) : "Reddit collector failed.";
  }
  await recordCollectorRun("reddit", outcome, startedAt).catch(() => undefined);
  return outcome;
}

// ---------------------------------------------------------------------------
// eBay — connected accounts only, Browse seller search on the existing app token.
// ---------------------------------------------------------------------------

export type EbaySellerItem = {
  itemId: string;
  title: string;
  url: string;
  priceCents: number | null;
  createdAt: string | null;
};

export async function searchEbayBySeller(username: string, limit = 50): Promise<EbaySellerItem[]> {
  if (!ebayConfigured()) return [];
  const access = await appToken();
  if (!access) return [];
  const url = new URL(`${ebayApi()}/buy/browse/v1/item_summary/search`);
  url.searchParams.set("q", "Pokemon");
  url.searchParams.set("category_ids", "183454");
  url.searchParams.set("filter", `sellers:{${username}}`);
  url.searchParams.set("limit", String(Math.min(limit, 200)));
  url.searchParams.set("sort", "newlyListed");
  const response = await fetch(url, {
    signal: AbortSignal.timeout(12_000),
    headers: {
      authorization: `Bearer ${access}`,
      "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
    },
  });
  if (!response.ok) throw new Error(`ebay ${response.status}`);
  const payload = (await response.json()) as {
    itemSummaries?: {
      itemId?: string;
      title?: string;
      itemWebUrl?: string;
      price?: { value?: string };
      currentBidPrice?: { value?: string };
      itemCreationDate?: string;
    }[];
  };
  return (payload.itemSummaries ?? []).map((item) => {
    const price = Number(item.price?.value ?? item.currentBidPrice?.value ?? NaN);
    return {
      itemId: typeof item.itemId === "string" ? item.itemId : "",
      title: typeof item.title === "string" ? item.title.slice(0, 300) : "",
      url: typeof item.itemWebUrl === "string" ? item.itemWebUrl : "",
      priceCents: Number.isFinite(price) ? Math.round(price * 100) : null,
      createdAt: typeof item.itemCreationDate === "string" ? item.itemCreationDate : null,
    };
  }).filter((item) => item.itemId && item.url);
}

export type EbayCollectorDeps = {
  listAccounts?: (userId: string) => Promise<{ provider: string; handle: string; status: string }[]>;
  searchSeller?: typeof searchEbayBySeller;
  storeFind?: typeof storeSocialFind;
  delay?: (ms: number) => Promise<void>;
};

/**
 * eBay collector: for every connected eBay account (any status — the
 * user connected it themselves; the finds stay unclaimed until a
 * verified claim), one Browse seller search per run, max 5 accounts,
 * 1s between calls. Active listings become finds. Ended/sold items
 * are NOT recorded here — the SoldComps leg already owns eBay sales,
 * and recording both would double-count.
 */
export async function runEbayCollector(
  userIds: string[],
  deps: EbayCollectorDeps = {},
): Promise<CollectorOutcome> {
  const startedAt = new Date();
  const storeFind = deps.storeFind ?? storeSocialFind;
  const searchSeller = deps.searchSeller ?? searchEbayBySeller;
  const delay = deps.delay ?? sleep;
  const outcome: CollectorOutcome = {
    source: "ebay",
    status: "ok",
    fetched: 0,
    newFinds: 0,
    matched: 0,
    salesRecorded: 0,
    error: null,
  };
  try {
    // The config gate applies only to the real eBay searcher; injected
    // deps (tests, other callers with their own transport) bypass it.
    if (!deps.searchSeller && !ebayConfigured()) {
      outcome.status = "failed";
      outcome.error = "eBay is not configured (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET).";
      await recordCollectorRun("ebay", outcome, startedAt).catch(() => undefined);
      return outcome;
    }
    const listAccounts = deps.listAccounts ?? listConnectedAccounts;
    const sellers: { userId: string; handle: string }[] = [];
    for (const userId of userIds) {
      const accounts = await listAccounts(userId).catch(() => []);
      for (const account of accounts) {
        if (account.provider === "ebay") sellers.push({ userId, handle: account.handle });
      }
    }
    for (const seller of sellers.slice(0, EBAY_COLLECTOR_MAX_ACCOUNTS_PER_RUN)) {
      const items = await searchSeller(seller.handle);
      outcome.fetched += items.length;
      for (const item of items) {
        const stored = await storeFind({
          source: "ebay",
          sourcePostId: item.itemId,
          sourceUrl: item.url,
          authorHandle: seller.handle,
          cardId: null,
          title: item.title,
          priceCents: item.priceCents,
          raw: { sellerUserId: seller.userId },
        }).catch(() => ({ find: null, isNew: false }));
        if (stored.isNew) outcome.newFinds += 1;
      }
      await delay(EBAY_COLLECTOR_DELAY_MS);
    }
  } catch (error) {
    outcome.status = isWallError(error) ? "walled" : "failed";
    outcome.error = error instanceof Error ? error.message.slice(0, 300) : "eBay collector failed.";
  }
  await recordCollectorRun("ebay", outcome, startedAt).catch(() => undefined);
  return outcome;
}

// ---------------------------------------------------------------------------
// Runner — one call for the cron route.
// ---------------------------------------------------------------------------

export type SocialCollectorsSummary = {
  reddit: CollectorOutcome;
  ebay: CollectorOutcome;
};

/**
 * Run every Phase 1 collector once. Reddit always runs; eBay runs
 * only for users with a connected eBay account — the cron route passes
 * the ids it knows (today: Dan's id from ADMIN_DISCORD_USER_ID, so his
 * connected eBay account is collected even before any other user
 * connects one). Collectors never throw: a failed source reports its
 * error on its run row and the other source still runs.
 */
export async function runSocialCollectors(
  ebayUserIds: string[] = [],
  deps: RedditCollectorDeps & EbayCollectorDeps = {},
): Promise<SocialCollectorsSummary> {
  const reddit = await runRedditCollector(deps);
  const ebay = await runEbayCollector(ebayUserIds, deps);
  return { reddit, ebay };
}
