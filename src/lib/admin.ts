import { DatabaseUnavailableError, dbOne, dbQuery, isDbNotSetupError } from "./db";
import { getAtRiskOrders, getDeliveryWatchHealth, type AtRiskOrderRow } from "./delivery-watch";
import { fetchGuild, guildIconUrl } from "./discord-guild";
import {
  SERVER_PER_SALE_BPS,
  billingLabel,
  listAllServers,
  pilotEndsAt,
  type GuildConfig,
} from "./guild-config";
import { currentUser, type SessionUser } from "./session";

/**
 * Admin panel data (spec §37, Dec 22 ~11:11pm + ~11:13pm) — Dan as
 * platform operator. A CLIENT is a Discord user (a person); a SERVER is
 * their storefront. The panel shows clients grouped with their servers,
 * per-server health and payment state, tickets across servers, plain-user
 * counts, everyone's purchases, the API/limit meters, and cron health.
 *
 * ACCESS: visible ONLY to Dan. The gate is his Discord user id in
 * ADMIN_DISCORD_USER_ID (Vercel, Production + Preview). Until it is set
 * the panel answers "not configured" to everyone and shows no data —
 * never a partial panel, never a leak to a non-admin. The id is a
 * Discord snowflake, never a secret, so a plain env var is right.
 *
 * DEGRADING: every loader degrades when its table is missing (migration
 * not applied yet) or the DB is down — the panel says "not tracked yet"
 * instead of pretending. No loader ever throws DatabaseUnavailableError
 * past this module except through the page's own setup notice.
 */

export function adminUserId(): string | null {
  const id = process.env.ADMIN_DISCORD_USER_ID?.trim() ?? "";
  return /^[0-9]{5,25}$/.test(id) ? id : null;
}

export function isAdminUser(user: SessionUser | null): boolean {
  return isAdminUserId(user?.id ?? null);
}

/** The same gate, by id alone — for server components that only have the id (e.g. the account hub). */
export function isAdminUserId(userId: string | null | undefined): boolean {
  const adminId = adminUserId();
  return Boolean(userId && adminId && userId === adminId);
}

export type AdminAccess =
  | { state: "ok"; user: SessionUser }
  | { state: "not-configured" }
  | { state: "signed-out" }
  | { state: "denied" };

export async function adminAccess(): Promise<AdminAccess> {
  if (!adminUserId()) return { state: "not-configured" };
  const user = await currentUser();
  if (!user) return { state: "signed-out" };
  if (!isAdminUser(user)) return { state: "denied" };
  return { state: "ok", user };
}

/** Per-sale take the panel reports — the DECIDED 2% (guild-config). server-subscription.ts still says 1% until fee PR #57 merges; the panel does not use it. */
export const ADMIN_PER_SALE_BPS = SERVER_PER_SALE_BPS;

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

async function count(table: string, where = ""): Promise<number> {
  try {
    const row = await dbOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM ${table} ${where}`);
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

export type AdminOverview = {
  servers: number;
  users: number;
  listings: number;
  orders: number;
  gmvCents: number;
  charsiTakeCents: number;
  openTickets: number;
  payingServers: number;
};

export async function getAdminOverview(): Promise<AdminOverview> {
  const [servers, users, listings, orders] = await Promise.all([
    count("discord_servers", "WHERE enabled"),
    count("users"),
    count("listings"),
    count("orders"),
  ]);
  let gmvCents = 0;
  let charsiTakeCents = 0;
  try {
    const row = await dbOne<{ gmv: string | null; take: string | null }>(
      `SELECT COALESCE(SUM(final_cents), 0)::text AS gmv, COALESCE(SUM(fee_cents), 0)::text AS take FROM orders WHERE status <> 'cancelled'`,
    );
    gmvCents = Number(row?.gmv ?? 0);
    charsiTakeCents = Number(row?.take ?? 0);
  } catch {
    // Orders table missing — totals stay zero.
  }
  const openTickets = await count("tickets", "WHERE status <> 'closed'");
  let payingServers = 0;
  try {
    const row = await dbOne<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM discord_servers WHERE enabled AND billing_status = 'active'`,
    );
    payingServers = Number(row?.n ?? 0);
  } catch {
    payingServers = 0;
  }
  return { servers, users, listings, orders, gmvCents, charsiTakeCents, openTickets, payingServers };
}

export type AdminServerRow = GuildConfig & {
  ownerName: string | null;
  channels: number;
  listings: number;
  orders: number;
  gmvCents: number;
  openTickets: number;
  stripeSubscriptionId: string | null;
  stripeCustomerId: string | null;
  pilotEndsAt: string | null;
  billing: string;
  iconUrl: string | null;
};

export async function getAdminServers(): Promise<AdminServerRow[]> {
  // Every server row, live or not — a removed/cancelled server must
  // stay visible here (its listings are kept, its storefront is dark),
  // or Dan silently loses eyes on it. The Live/Offline marker rides
  // on the row's enabled + storefrontEnabled (GuildConfig fields).
  const servers = await listAllServers();
  if (servers.length === 0) return [];

  let ownerNames = new Map<string, string>();
  try {
    const rows = await dbQuery<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id = ANY($1)`, [
      servers.map((server) => server.ownerId).filter((id): id is string => Boolean(id)),
    ]);
    ownerNames = new Map(rows.map((row) => [row.id, row.name]));
  } catch {
    ownerNames = new Map();
  }

  const rows = await Promise.all(
    servers.map(async (server) => {
      const guildId = server.guildId;
      let channels = 0;
      let listings = 0;
      let orders = 0;
      let gmvCents = 0;
      let openTickets = 0;
      let stripeSubscriptionId: string | null = null;
      let stripeCustomerId: string | null = null;
      try {
        const channelRow = await dbOne<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM discord_channels WHERE guild_id = $1 AND enabled`,
          [guildId],
        );
        channels = Number(channelRow?.n ?? 0);
      } catch {
        channels = 0;
      }
      try {
        const listingRow = await dbOne<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM listings WHERE source_guild_id = $1`,
          [guildId],
        );
        listings = Number(listingRow?.n ?? 0);
      } catch {
        listings = 0;
      }
      try {
        const orderRow = await dbOne<{ n: string; gmv: string | null }>(
          `SELECT COUNT(*)::text AS n, COALESCE(SUM(o.final_cents), 0)::text AS gmv
           FROM orders o JOIN listings l ON l.id = o.listing_id
           WHERE l.source_guild_id = $1 AND o.status <> 'cancelled'`,
          [guildId],
        );
        orders = Number(orderRow?.n ?? 0);
        gmvCents = Number(orderRow?.gmv ?? 0);
      } catch {
        orders = 0;
        gmvCents = 0;
      }
      try {
        const ticketRow = await dbOne<{ n: string }>(
          `SELECT COUNT(*)::text AS n FROM tickets t WHERE t.status <> 'closed' AND (
             EXISTS (SELECT 1 FROM listings l WHERE l.id::text = t.listing_id AND l.source_guild_id = $1)
             OR EXISTS (SELECT 1 FROM orders o JOIN listings l ON l.id = o.listing_id WHERE o.id = t.order_id AND l.source_guild_id = $1)
           )`,
          [guildId],
        );
        openTickets = Number(ticketRow?.n ?? 0);
      } catch {
        openTickets = 0;
      }
      try {
        const billingRow = await dbOne<{ stripe_subscription_id: string | null; stripe_customer_id: string | null }>(
          `SELECT stripe_subscription_id, stripe_customer_id FROM discord_servers WHERE guild_id = $1`,
          [guildId],
        );
        stripeSubscriptionId = billingRow?.stripe_subscription_id ?? null;
        stripeCustomerId = billingRow?.stripe_customer_id ?? null;
      } catch {
        stripeSubscriptionId = null;
        stripeCustomerId = null;
      }
      // Avatar: the server's own branding icon first, then its real
      // Discord guild icon (same fallback as /servers), then a letter tile.
      let iconUrl = server.branding.iconUrl;
      if (!iconUrl) {
        try {
          const guild = await fetchGuild(guildId);
          iconUrl = guildIconUrl(guildId, guild?.icon ?? null);
        } catch {
          iconUrl = null;
        }
      }
      const pilotEnd = pilotEndsAt(server);
      return {
        ...server,
        ownerName: server.ownerId ? (ownerNames.get(server.ownerId) ?? server.ownerId) : null,
        channels,
        listings,
        orders,
        gmvCents,
        openTickets,
        stripeSubscriptionId,
        stripeCustomerId,
        pilotEndsAt: pilotEnd ? pilotEnd.toISOString() : null,
        billing: billingLabel(server),
        iconUrl,
      };
    }),
  );
  return rows;
}

export type AdminUserRow = {
  id: string;
  name: string;
  avatarUrl: string | null;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  guildCount: number;
  isOwner: boolean;
};

export async function getAdminUsers(limit = 50): Promise<AdminUserRow[]> {
  try {
    const rows = await dbQuery<{
      id: string;
      name: string;
      avatar_url: string | null;
      first_seen_at: Date | string | null;
      last_seen_at: Date | string | null;
      guild_count: string;
      is_owner: boolean;
    }>(
      `SELECT u.id, u.name, u.avatar_url, u.first_seen_at, u.last_seen_at,
              (SELECT COUNT(*) FROM user_guilds g WHERE g.user_id = u.id)::text AS guild_count,
              EXISTS (SELECT 1 FROM discord_servers s WHERE s.owner_id = u.id) AS is_owner
       FROM users u ORDER BY u.last_seen_at DESC LIMIT $1`,
      [Math.max(1, Math.min(200, Math.floor(limit) || 50))],
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      avatarUrl: row.avatar_url,
      firstSeenAt: toIso(row.first_seen_at),
      lastSeenAt: toIso(row.last_seen_at),
      guildCount: Number(row.guild_count ?? 0),
      isOwner: row.is_owner,
    }));
  } catch (error) {
    if (isDbNotSetupError(error) || error instanceof DatabaseUnavailableError) return [];
    throw error;
  }
}

export type AdminOrderRow = {
  id: string;
  cardId: string | null;
  kind: string | null;
  company: string | null;
  grade: string | null;
  buyerName: string | null;
  sellerName: string | null;
  finalCents: number;
  feeCents: number;
  status: string;
  createdAt: string | null;
};

export async function getAdminOrders(limit = 50): Promise<AdminOrderRow[]> {
  try {
    const rows = await dbQuery<{
      id: string;
      card_id: string | null;
      kind: string | null;
      company: string | null;
      grade: string | null;
      buyer_name: string | null;
      seller_name: string | null;
      final_cents: number;
      fee_cents: number;
      status: string;
      created_at: Date | string | null;
    }>(
      `SELECT o.id, l.card_id, l.kind, l.company, l.grade,
              o.buyer_name, l.seller_name,
              o.final_cents, o.fee_cents, o.status, o.created_at
       FROM orders o LEFT JOIN listings l ON l.id = o.listing_id
       ORDER BY o.created_at DESC LIMIT $1`,
      [Math.max(1, Math.min(200, Math.floor(limit) || 50))],
    );
    return rows.map((row) => ({
      id: row.id,
      cardId: row.card_id,
      kind: row.kind,
      company: row.company,
      grade: row.grade,
      buyerName: row.buyer_name,
      sellerName: row.seller_name,
      finalCents: row.final_cents,
      feeCents: row.fee_cents,
      status: row.status,
      createdAt: toIso(row.created_at),
    }));
  } catch (error) {
    if (isDbNotSetupError(error) || error instanceof DatabaseUnavailableError) return [];
    throw error;
  }
}

export type AdminTicketRow = {
  id: string;
  subject: string;
  reporterName: string;
  status: string;
  source: string;
  createdAt: string | null;
};

export async function getAdminTickets(limit = 20): Promise<AdminTicketRow[]> {
  try {
    const rows = await dbQuery<{
      id: string;
      subject: string;
      reporter_name: string;
      status: string;
      source: string;
      created_at: Date | string | null;
    }>(
      `SELECT id, subject, reporter_name, status, source, created_at
       FROM tickets ORDER BY created_at DESC LIMIT $1`,
      [Math.max(1, Math.min(100, Math.floor(limit) || 20))],
    );
    return rows.map((row) => ({
      id: row.id,
      subject: row.subject,
      reporterName: row.reporter_name,
      status: row.status,
      source: row.source,
      createdAt: toIso(row.created_at),
    }));
  } catch (error) {
    if (isDbNotSetupError(error) || error instanceof DatabaseUnavailableError) return [];
    throw error;
  }
}

export type CronStatus = "ok" | "stale" | "failing" | "unknown";

/** One pull run, as the history table shows it. `errors` holds Discord's own messages for that run. */
export type CronRun = {
  runAt: string;
  ok: boolean;
  messagesFetched: number | null;
  draftsCreated: number | null;
  errors: string[];
};

export type CronHealth = {
  id: string;
  label: string;
  schedule: string;
  lastActivity: string | null;
  source: string;
  status: CronStatus;
  detail: string;
  /** Error text from the latest run, when it errored — Discord's own message, e.g. the 401. */
  lastError: string | null;
  /** Run time of the first run in the current consecutive-failure streak; null when the latest run was fine. */
  failingSince: string | null;
  /** How many runs in a row have errored, newest first. 0 when the latest run was fine. */
  consecutiveFailures: number;
  /** Last 10 runs, newest first. Only the Discord pull has a run log — every other cron reads []. */
  history: CronRun[];
};

/**
 * Cron health, derived per job. `intervalMinutes` is how often the job
 * should run; ok means the last activity is within one interval plus a
 * grace of one more interval (capped at 12h — a daily job is stale after
 * 36h, a 15-minute job after 30 minutes), stale means older, failing
 * means the last run itself reported errors. A job with no observable
 * activity at all reads "unknown" — never ok.
 */
export function cronStatus(
  lastActivity: Date | null,
  intervalMinutes: number,
  latestErrors: number,
  now = new Date(),
): CronStatus {
  if (latestErrors > 0) return "failing";
  if (!lastActivity) return "unknown";
  const ageMinutes = (now.getTime() - lastActivity.getTime()) / 60000;
  const threshold = intervalMinutes + Math.min(intervalMinutes, 720);
  if (ageMinutes <= threshold) return "ok";
  return "stale";
}

type PullRunRow = {
  run_at: Date | string;
  errors: unknown;
  messages_fetched: number | null;
  drafts_created: number | null;
};

function pullErrorTexts(errors: unknown): string[] {
  if (!Array.isArray(errors)) return [];
  const out: string[] = [];
  for (const entry of errors) {
    if (typeof entry === "string" && entry) out.push(entry);
    else if (entry && typeof entry === "object" && typeof (entry as { error?: unknown }).error === "string") {
      out.push((entry as { error: string }).error);
    }
  }
  return out;
}

/**
 * Failure history for the Discord pull, newest first (Dec 25 ~00:57am standing rule: never lose eyes on an
 * enlisted server — a dead pull must be obvious, with since-when and how, not just a quiet status row).
 * The pull wrote its errors as PullRunError objects { guild_id, channel_id, error, timeout } (see
 * discord-scrape-store.ts); tolerate plain strings too. The streak counts consecutive erroring runs from
 * the newest backwards — an ok run breaks it, so an old failure that recovered does not keep reading as
 * "failing since" forever.
 */
export function pullRunHistory(rows: PullRunRow[]): {
  history: CronRun[];
  consecutiveFailures: number;
  failingSince: string | null;
  lastError: string | null;
} {
  const history: CronRun[] = rows.map((row) => {
    const errors = pullErrorTexts(row.errors);
    return {
      runAt: toIso(row.run_at) ?? "",
      ok: errors.length === 0,
      messagesFetched: row.messages_fetched,
      draftsCreated: row.drafts_created,
      errors,
    };
  });
  let consecutiveFailures = 0;
  for (const run of history) {
    if (!run.ok) consecutiveFailures += 1;
    else break;
  }
  const failingSince =
    consecutiveFailures > 0 ? (history[consecutiveFailures - 1]?.runAt ?? null) : null;
  const lastError = history[0]?.errors[0] ?? null;
  return { history, consecutiveFailures, failingSince, lastError };
}

async function maxTimestamp(query: string, params: unknown[] = []): Promise<Date | null> {
  try {
    const row = await dbOne<{ t: Date | string | null }>(query, params);
    if (!row?.t) return null;
    return row.t instanceof Date ? row.t : new Date(row.t);
  } catch {
    return null;
  }
}

export async function getCronHealth(now = new Date()): Promise<CronHealth[]> {
  // Discord pull — the only cron with a real run log (migration 028).
  // Last 10 runs: the history is what catches a pull dying silently
  // (Dec 21–24 it errored every run, 0 messages imported, and nobody
  // was told). The streak + first-error time come from pullRunHistory.
  let pullLast: Date | null = null;
  let pullErrors = 0;
  let pullDetail = "No runs recorded yet.";
  let pullHistory: CronRun[] = [];
  let pullFailingSince: string | null = null;
  let pullConsecutiveFailures = 0;
  let pullLastError: string | null = null;
  try {
    const rows = await dbQuery<PullRunRow>(
      `SELECT run_at, errors, messages_fetched, drafts_created FROM discord_pull_runs ORDER BY run_at DESC LIMIT 10`,
    );
    const parsed = pullRunHistory(rows);
    pullHistory = parsed.history;
    pullFailingSince = parsed.failingSince;
    pullConsecutiveFailures = parsed.consecutiveFailures;
    pullLastError = parsed.lastError;
    if (rows.length > 0) {
      const latest = rows[0]!;
      pullLast = latest.run_at instanceof Date ? latest.run_at : new Date(latest.run_at);
      pullErrors = pullHistory[0]?.errors.length ?? 0;
      pullDetail =
        pullErrors > 0
          ? `${pullErrors} error(s) on the last run — the Discord message is shown below.`
          : `Last run fetched ${latest.messages_fetched ?? 0} message(s), drafted ${latest.drafts_created ?? 0} listing(s).`;
    }
  } catch {
    pullLast = null;
    pullDetail = "Pull-run table not readable (migration 028 not applied yet).";
  }

  const digestLast = await maxTimestamp(`SELECT MAX(generated_at) AS t FROM server_digests`);
  const salesLast = await maxTimestamp(`SELECT MAX(fetched_at) AS t FROM price_sales`);
  const pricesLast = await maxTimestamp(`SELECT MAX(day) AS t FROM price_history`);
  const externalLast = await maxTimestamp(`SELECT MAX(external_checked_at) AS t FROM listings`);
  const alertsLast = await maxTimestamp(`SELECT MAX(last_checked_at) AS t FROM ebay_favorite_checks`);
  const dropsLast = await maxTimestamp(`SELECT MAX(created_at) AS t FROM drop_claims`);
  const webhookLast = await maxTimestamp(
    `SELECT MAX(updated_at) AS t FROM webhook_deliveries WHERE status = 'delivered'`,
  );
  let webhookFailed = 0;
  try {
    const row = await dbOne<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM webhook_deliveries WHERE status = 'failed'`,
    );
    webhookFailed = Number(row?.n ?? 0);
  } catch {
    webhookFailed = 0;
  }
  // Most recent failed delivery's own error text, so the alert shows why, not just a count.
  let webhookLastError: string | null = null;
  try {
    const row = await dbOne<{ e: string | null }>(
      `SELECT last_error AS e FROM webhook_deliveries WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 1`,
    );
    webhookLastError = row?.e ?? null;
  } catch {
    webhookLastError = null;
  }
  // Billing expiry writes no run log — the observable signal is pilots
  // sitting past their end date without being flipped.
  let expiredPilots = 0;
  try {
    const row = await dbOne<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM discord_servers WHERE billing_status = 'pilot' AND pilot_started_at IS NOT NULL AND pilot_started_at < now() - interval '30 days'`,
    );
    expiredPilots = Number(row?.n ?? 0);
  } catch {
    expiredPilots = 0;
  }

  // Every cron without a run log reads empty history — never a made-up one.
  const noHistory = { lastError: null, failingSince: null, consecutiveFailures: 0, history: [] as CronRun[] };

  const jobs: CronHealth[] = [
    {
      id: "discord-pull",
      label: "Discord pull (15 min)",
      schedule: "Every 15 minutes (Vercel Schedule)",
      lastActivity: pullLast ? pullLast.toISOString() : null,
      source: "discord_pull_runs",
      status: cronStatus(pullLast, 15, pullErrors, now),
      detail: pullDetail,
      lastError: pullLastError,
      failingSince: pullFailingSince,
      consecutiveFailures: pullConsecutiveFailures,
      history: pullHistory,
    },
    {
      id: "server-digests",
      label: "Server digests",
      schedule: "Daily 07:00 UTC",
      lastActivity: digestLast ? digestLast.toISOString() : null,
      source: "server_digests.generated_at",
      status: cronStatus(digestLast, 1440, 0, now),
      detail: digestLast ? "Latest digest generated." : "No digest generated yet — needs imported messages first.",
      ...noHistory,
    },
    {
      id: "sales-import",
      label: "Sales import (collectors)",
      schedule: "Daily 13:00 UTC",
      lastActivity: salesLast ? salesLast.toISOString() : null,
      source: "price_sales.fetched_at",
      status: cronStatus(salesLast, 1440, 0, now),
      detail: salesLast ? "Latest sale recorded." : "No sales recorded yet.",
      ...noHistory,
    },
    {
      id: "refresh-prices",
      label: "Price refresh",
      schedule: "Daily 09:00 UTC",
      lastActivity: pricesLast ? pricesLast.toISOString() : null,
      source: "price_history.day",
      status: cronStatus(pricesLast, 1440, 0, now),
      detail: pricesLast ? "Latest price day refreshed." : "No price history yet.",
      ...noHistory,
    },
    {
      id: "favorites-alerts",
      label: "Favorites alerts",
      schedule: "Daily 08:00 UTC",
      lastActivity: alertsLast ? alertsLast.toISOString() : null,
      source: "ebay_favorite_checks.last_checked_at",
      status: cronStatus(alertsLast, 1440, 0, now),
      detail: alertsLast ? "Latest favorite check." : "No favorite check recorded yet.",
      ...noHistory,
    },
    {
      id: "external-status",
      label: "External listing status sync",
      schedule: "Daily 11:00 UTC",
      lastActivity: externalLast ? externalLast.toISOString() : null,
      source: "listings.external_checked_at",
      status: cronStatus(externalLast, 1440, 0, now),
      detail: externalLast ? "Latest eBay status check." : "No external listing checked yet.",
      ...noHistory,
    },
    {
      id: "drops",
      label: "Live drops",
      schedule: "Daily 12:00 UTC",
      lastActivity: dropsLast ? dropsLast.toISOString() : null,
      source: "drop_claims.created_at",
      status: cronStatus(dropsLast, 1440, 0, now),
      detail: dropsLast ? "Latest drop claim." : "No drop claim yet — drops may simply not have run.",
      ...noHistory,
    },
    {
      id: "billing-expiry",
      label: "Billing expiry (pilot → paid)",
      schedule: "Daily 12:00 UTC",
      lastActivity: null,
      source: "No run log — pilots past end date",
      status: expiredPilots > 0 ? "stale" : "unknown",
      detail:
        expiredPilots > 0
          ? `${expiredPilots} pilot(s) past their 30-day end date — check the billing-expiry cron.`
          : "No run record; no pilot is past its end date right now.",
      ...noHistory,
    },
    {
      id: "webhook-deliveries",
      label: "Webhook deliveries",
      schedule: "Daily 12:00 UTC",
      lastActivity: webhookLast ? webhookLast.toISOString() : null,
      source: "webhook_deliveries.updated_at",
      status: cronStatus(webhookLast, 1440, webhookFailed, now),
      detail:
        webhookFailed > 0
          ? `${webhookFailed} failed deliverie(s) waiting on retry.`
          : webhookLast
            ? "Latest delivery completed."
            : "No webhook delivery yet.",
      lastError: webhookLastError,
      failingSince: null,
      consecutiveFailures: 0,
      history: [],
    },
  ];
  return jobs;
}

export type DbSize = {
  bytes: number | null;
  tables: { name: string; rows: number }[];
};

export type DeliveryWatchPanel = {
  atRisk: AtRiskOrderRow[];
  lastFlaggedAt: string | null;
  openFlags: number;
};

/**
 * Delivery watch for the panel (Dec 25, 2026 — ticket automation,
 * PR #73): the panel never queries order_delivery_flags itself, it
 * only displays what delivery-watch.ts reports — getAtRiskOrders()
 * for the open-flag list, getDeliveryWatchHealth() for the health
 * line. Both degrade to empty when migration 036 (ticket automation)
 * is not applied yet or the DB is down; the panel says "no flags
 * recorded yet" instead of pretending the watch is healthy.
 */
export async function getDeliveryWatchPanel(): Promise<DeliveryWatchPanel> {
  try {
    const [atRisk, health] = await Promise.all([getAtRiskOrders(50), getDeliveryWatchHealth()]);
    return { atRisk, lastFlaggedAt: health.lastFlaggedAt, openFlags: health.openFlags };
  } catch {
    return { atRisk: [], lastFlaggedAt: null, openFlags: 0 };
  }
}

export async function getDbSize(): Promise<DbSize> {
  let bytes: number | null = null;
  try {
    const row = await dbOne<{ bytes: string }>(`SELECT pg_database_size(current_database())::text AS bytes`);
    bytes = Number(row?.bytes ?? 0) || null;
  } catch {
    bytes = null;
  }
  const tables: { name: string; rows: number }[] = [];
  for (const name of ["users", "listings", "orders", "price_sales", "discord_imports", "api_usage"]) {
    tables.push({ name, rows: await count(name) });
  }
  return { bytes, tables };
}
