import { getCatalog, toPublic } from "./catalog";
import { listAllInBucket } from "./collection-store";
import { buildNotificationDMComponents, CHARSI_GOLD, discordConfigured, sendDiscordDM, type DiscordEmbed } from "./discord";
import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { ebaySoldItemUrl } from "./ebay-links";
import { emailConfigured, sendEmail, type AlertEmail } from "./email";
import {
  favoritesFromEntries,
  getAlertSettings,
  getSentListingIds,
  matchNewListings,
  recordSentAlerts,
  type Favorite,
  type RecentListing,
} from "./favorites-store";
import { getListingPhotoUrls } from "./marketplace-store";
import { gradeScope } from "./price-history";
import { printKey, printLabel } from "./prints";
import { asPrintSlug } from "./marketplace";
import { parseDigestCadence, type DigestCadence } from "./wishlist-digest";

/**
 * Notification center (slice 22, spec §25). One feed is the source of
 * truth: one row per event per user in the `notifications` table
 * (migration 035), and delivery channels fan out from the row —
 * Discord DM (ON by default), email (opt-in), browser push (opt-in,
 * part 2 of slice 22), SMS (opt-in, LATER — no sender yet).
 *
 * Every function here is best-effort and never throws for a missing
 * migration, a missing email, or a failed send — a notification must
 * never break the offer, bid, or sale that created it. The one
 * exception is a genuinely unavailable database
 * (DatabaseUnavailableError), which propagates so the caller can
 * answer 503. Until migration 035 is applied every function skips
 * quietly (isDbNotSetupError) — and production's tables drifted
 * further than that (Dec 25, 2026, Neon column-list check bf67bd15:
 * notifications is id bigint / user_id UUID with NO link, ref_type,
 * or ref_id and no dedupe index; notification_preferences is user_id
 * UUID with NO discord_dm / muted_types). Migration 049 in this PR
 * is the corrective that aligns them with the code; until it is
 * applied, emit returns notSetup and logs it — never silent.
 *
 * One event → one notification record → fan out to enabled channels;
 * never one notification per channel in the bell. The unique key
 * (user, type, ref) dedupes redelivered webhooks and double emits.
 */

/** Event kinds the feed carries. "offer_countered" and "message_received" arrive with the Dec 25 messaging build (counter-offers + on-site DM threads) — the counter notification rides on the offer_event row id, never the offer id, so two counters on one offer never dedupe each other away. "ticket_created" is the admin's ping when a ticket opens (bug reports, Dec 25) — the reporter is never notified of their own ticket. */
export type NotificationType =
  | "offer_received"
  | "offer_accepted"
  | "offer_declined"
  | "offer_countered"
  | "message_received"
  | "inquiry_received"
  | "outbid"
  | "bid_received"
  | "sale_completed"
  | "order_shipped"
  | "ticket_reply"
  | "ticket_assigned"
  | "ticket_closed"
  | "ticket_created"
  | "favorite_listing"
  | "favorite_sale"
  | "listing_price_changed"
  | "listing_sold"
  | "listing_removed"
  | "saved_search_listing"
  | "saved_search_sale"
  | "claim_available"
  | "claim_confirmed";

export type NotificationRow = {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  link: string;
  /** Thumbnail URL for the row (migration 042) — null until it is applied or when the event has no picture. */
  thumbnailUrl: string | null;
  refType: string | null;
  refId: string | null;
  isRead: boolean;
  createdAt: string;
};

export type NotificationPreferences = {
  /** Discord DM — ON by default (Dan, Dec 22). */
  discordDm: boolean;
  /** Email — opt-in (Dan, Dec 22). */
  email: boolean;
  /** Browser push — opt-in; wired in slice 22 part 2 (web-push). */
  push: boolean;
  /** SMS — opt-in, LATER; no sender yet, so the settings toggle stays disabled until one exists. */
  sms: boolean;
  /** Event kinds the user silenced (e.g. ["outbid"]) — everything else still notifies. */
  mutedTypes: string[];
  /**
   * Proactive wishlist digest (Dec 25, ~03:34am): an occasional
   * status-update DM — off by default, weekly at most. digestEnabled
   * false means never; digestCadence is "weekly" (default) or
   * "monthly"; digestLastSentAt is when the last digest DM went out
   * (null = never sent). The digest NEVER replaces instant alerts.
   */
  digestEnabled: boolean;
  digestCadence: DigestCadence;
  digestLastSentAt: string | null;
};

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  discordDm: true,
  email: false,
  push: false,
  sms: false,
  mutedTypes: [],
  digestEnabled: false,
  digestCadence: "weekly",
  digestLastSentAt: null,
};

/**
 * DEPRECATED (Dec 25, ~02:53am — Dan: "We don't need saved searches.
 * The wishlist is essentially the same thing."). The saved_searches
 * table and these accessors stay — the table is NOT deleted and
 * existing rows are NOT wiped — but nothing creates new searches
 * anymore (the API routes and the UI are gone) and no alert path
 * matches on them. The wishlist favorites are the only watch now.
 * Kept so old rows stay readable and the seed reconcile can delete
 * Dan's duplicates; delete this whole block only when the table goes.
 */
export type SavedSearch = {
  id: string;
  userId: string;
  name: string;
  /** Watch target kind: 'card' today; 'pack' / 'box' later (sealed product). The matcher only implements 'card' — a pack/box watch is stored, never matched, until that branch exists. */
  targetType: "card" | "pack" | "box";
  /** Null for a free-text-only search. */
  cardId: string | null;
  query: string;
  maxPriceCents: number | null;
  /** Optional print filter (e.g. 'reverse-holo'): '' watches every print, a slug matches only that print. */
  printSlug: string;
  /** Optional grade filter (e.g. PSA + 9) — both must be set to filter. */
  gradeCompany: string | null;
  grade: string | null;
  /** Optional raw-condition filter (e.g. Near Mint) — graded listings never match a condition filter. */
  condition: string | null;
  notifyNew: boolean;
  notifySold: boolean;
  createdAt: string;
};

type NotificationDbRow = {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  link: string;
  image_url?: string | null;
  ref_type: string | null;
  ref_id: string | null;
  is_read: boolean;
  created_at: Date;
};

function toRow(row: NotificationDbRow): NotificationRow {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type as NotificationType,
    title: row.title,
    body: row.body,
    link: row.link,
    thumbnailUrl: typeof row.image_url === "string" && row.image_url !== "" ? row.image_url : null,
    refType: row.ref_type,
    refId: row.ref_id,
    isRead: row.is_read,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

const NOTIFICATION_COLS =
  `id, user_id AS "userId", type, title, body, link, image_url AS "imageUrl", ref_type AS "refType", ref_id AS "refId", is_read AS "isRead", created_at AS "createdAt"`;

const NOTIFICATION_COLS_LEGACY =
  `id, user_id AS "userId", type, title, body, link, ref_type AS "refType", ref_id AS "refId", is_read AS "isRead", created_at AS "createdAt"`;

/** The email address on file for a user (their listing-alerts address), or null. */
export async function notificationEmailFor(userId: string): Promise<string | null> {
  try {
    const settings = await getAlertSettings(userId);
    return settings?.email?.trim() ? settings.email : null;
  } catch {
    return null;
  }
}

type NotificationPreferencesDbRow = {
  discord_dm: boolean;
  email: boolean;
  push: boolean;
  sms: boolean;
  muted_types: string[] | null;
  digest_enabled?: boolean | null;
  digest_cadence?: string | null;
  digest_last_sent_at?: Date | string | null;
};

function toNotificationPreferences(row: NotificationPreferencesDbRow): NotificationPreferences {
  return {
    discordDm: row.discord_dm,
    email: row.email,
    push: row.push,
    sms: row.sms,
    mutedTypes: Array.isArray(row.muted_types) ? row.muted_types : [],
    // The digest columns arrive with migration 047 — until it is
    // applied the legacy select omits them and the digest reads off.
    digestEnabled: row.digest_enabled === true,
    digestCadence: parseDigestCadence(row.digest_cadence),
    digestLastSentAt:
      row.digest_last_sent_at instanceof Date
        ? row.digest_last_sent_at.toISOString()
        : typeof row.digest_last_sent_at === "string"
          ? row.digest_last_sent_at
          : null,
  };
}

/**
 * The digest columns arrive with migration 047 — until it is applied
 * the select fails with 42703 (undefined column), so retry without
 * them instead of reporting the whole prefs row as missing.
 */
export async function getNotificationPreferences(userId: string): Promise<NotificationPreferences> {
  try {
    let row: NotificationPreferencesDbRow | null;
    try {
      row = await dbOne<NotificationPreferencesDbRow>(
        `SELECT discord_dm, email, push, sms, muted_types, digest_enabled, digest_cadence, digest_last_sent_at FROM notification_preferences WHERE user_id = $1`,
        [userId],
      );
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42703") {
        row = await dbOne<NotificationPreferencesDbRow>(
          `SELECT discord_dm, email, push, sms, muted_types FROM notification_preferences WHERE user_id = $1`,
          [userId],
        );
      } else {
        throw error;
      }
    }
    if (!row) return { ...DEFAULT_NOTIFICATION_PREFERENCES, mutedTypes: [] };
    return toNotificationPreferences(row);
  } catch (error) {
    if (isDbNotSetupError(error)) return { ...DEFAULT_NOTIFICATION_PREFERENCES, mutedTypes: [] };
    throw error;
  }
}

export async function saveNotificationPreferences(userId: string, prefs: NotificationPreferences): Promise<NotificationPreferences | null> {
  try {
    let row: NotificationPreferencesDbRow | null;
    try {
      row = await dbOne<NotificationPreferencesDbRow>(
        // digest_last_sent_at is NOT written here — recordDigestSent
        // owns it, so saving prefs from the account form (which never
        // carries a last-sent value) can never wipe the anti-nag
        // timestamp and make a digest due again at once.
        `INSERT INTO notification_preferences (user_id, discord_dm, email, push, sms, muted_types, digest_enabled, digest_cadence, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (user_id) DO UPDATE SET discord_dm = EXCLUDED.discord_dm, email = EXCLUDED.email, push = EXCLUDED.push, sms = EXCLUDED.sms, muted_types = EXCLUDED.muted_types, digest_enabled = EXCLUDED.digest_enabled, digest_cadence = EXCLUDED.digest_cadence, updated_at = now()
         RETURNING discord_dm, email, push, sms, muted_types, digest_enabled, digest_cadence, digest_last_sent_at`,
        [userId, prefs.discordDm, prefs.email, prefs.push, prefs.sms, prefs.mutedTypes, prefs.digestEnabled, prefs.digestCadence],
      );
    } catch (error) {
      // Migration 043 not applied yet: the digest columns don't
      // exist, so save the rest without them — and report the digest
      // as off (what is actually stored), not as the user asked.
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42703") {
        row = await dbOne<NotificationPreferencesDbRow>(
          `INSERT INTO notification_preferences (user_id, discord_dm, email, push, sms, muted_types, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, now())
           ON CONFLICT (user_id) DO UPDATE SET discord_dm = EXCLUDED.discord_dm, email = EXCLUDED.email, push = EXCLUDED.push, sms = EXCLUDED.sms, muted_types = EXCLUDED.muted_types, updated_at = now()
           RETURNING discord_dm, email, push, sms, muted_types`,
          [userId, prefs.discordDm, prefs.email, prefs.push, prefs.sms, prefs.mutedTypes],
        );
        if (!row) return null;
        return { ...toNotificationPreferences(row), digestEnabled: false, digestCadence: "weekly", digestLastSentAt: null };
      }
      throw error;
    }
    if (!row) return null;
    return toNotificationPreferences(row);
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Users who opted into the wishlist digest (Dec 25, ~03:34am).
 * Best-effort: migration 047 not applied yet reads as nobody opted
 * in, so the cron sends nothing instead of failing the run.
 */
export async function listDigestEnabledUsers(): Promise<{ userId: string; digestEnabled: true; digestCadence: DigestCadence; digestLastSentAt: string | null }[]> {
  try {
    const rows = await dbQuery<{ userId: string; digestCadence: string | null; digestLastSentAt: Date | string | null }>(
      `SELECT user_id AS "userId", digest_cadence AS "digestCadence", digest_last_sent_at AS "digestLastSentAt"
         FROM notification_preferences WHERE digest_enabled = TRUE ORDER BY updated_at ASC LIMIT 50`,
    );
    return rows.map((row) => ({
      userId: row.userId,
      // The WHERE clause above guarantees this — isDigestDue reads it,
      // so it must ride along, not be re-derived by the caller.
      digestEnabled: true as const,
      digestCadence: parseDigestCadence(row.digestCadence),
      digestLastSentAt:
        row.digestLastSentAt instanceof Date ? row.digestLastSentAt.toISOString() : typeof row.digestLastSentAt === "string" ? row.digestLastSentAt : null,
    }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Record that a digest DM went out (the cron's anti-nag: the next
 * one is only due after the cadence elapses). Best-effort — a
 * missing migration 047 just means the next run sends again, which
 * the cron's own dedupe (one send per run) still bounds.
 */
export async function recordDigestSent(userId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const row = await dbOne<{ user_id: string }>(
      `UPDATE notification_preferences SET digest_last_sent_at = $2, updated_at = now() WHERE user_id = $1 RETURNING user_id`,
      [userId, now.toISOString()],
    );
    return row !== null;
  } catch {
    return false;
  }
}

export type EmitInput = {
  userId: string;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  /**
   * Thumbnail for the row and the DM/email (Dec 25, ~01:28am — rich
   * alert content): the listing's own photo first, else the catalog
   * art. Stored on the row (migration 042) so the bell shows the card.
   */
  thumbnailUrl?: string | null;
  /** What the event is about — ('offer', offerId), ('listing', listingId), ('order', orderId), ('ticket', ticketId). */
  refType?: string;
  refId?: string;
  /**
   * Email override. When given, this exact email goes out instead of the
   * generic title/body one — callers with a richer template (outbid
   * minimum bid, auction won) pass theirs here.
   */
  email?: AlertEmail | null;
  /**
   * "preference" (default): email goes out only when the user opted into
   * email notifications. "transactional": email goes out whenever an
   * address is on file, ignoring the opt-in — for events that already
   * had that contract before the feed existed (outbid, auction close),
   * so slice 22 never silently stops an email someone already got.
   */
  emailMode?: "preference" | "transactional";
  /** Channels to skip even when enabled — for callers that already sent that channel themselves. */
  skipChannels?: ("email" | "discord")[];
};

export type EmitResult = {
  /** False when the row already existed (same event key) or migration 035 is not applied. */
  created: boolean;
  duplicate?: boolean;
  notSetup?: boolean;
  /**
   * True when the row was written by the degraded fallback (no ref
   * columns — the production table predates them, see migration 049).
   * Delivery still happened; the row just cannot dedupe. The route
   * logs it, and the fix is applying migration 049, not retrying.
   */
  degraded?: boolean;
  /** The Discord DM failure in plain words, when the DM was attempted and failed — never swallowed. */
  dmError?: string;
  delivered: { discordDm: boolean; email: boolean };
};

/**
 * Pure: one DM embed for a notification — title, body, and the link to act on.
 * `thumbnailUrl` (Dec 25, ~01:28am) puts the card's picture on the embed
 * so a sale/offer alert is identifiable at a glance, like the listing alerts.
 */
export function buildNotificationDMEmbed(input: { title: string; body: string; link: string; thumbnailUrl?: string | null }): DiscordEmbed {
  const description = input.link ? `${input.body}\n\n[View on Charsi](${input.link})` : input.body;
  const thumbnail =
    input.thumbnailUrl?.trim() && /^https?:\/\//.test(input.thumbnailUrl.trim()) ? { url: input.thumbnailUrl.trim() } : undefined;
  return {
    title: input.title,
    description,
    color: CHARSI_GOLD,
    thumbnail,
    footer: { text: "You're getting this because you turned on notifications on Charsi. Turn them off from your account page." },
  };
}

/**
 * Record one notification and fan it out to the user's enabled
 * channels. Best-effort — never throws for a missing table, a missing
 * email, or a failed send. A duplicate event key (same user, type,
 * ref) creates nothing and sends nothing.
 *
 * Failures are observable now (Dec 25, 2026 — before this, a failed
 * DM was swallowed and the buyer was told Discord failed when the
 * real failure was upstream): the DM error string rides on the
 * result, notSetup is logged with the event, and a degraded write
 * (production table missing the ref columns, migration 049) is
 * logged too. Callers must use these fields for honest copy — never
 * claim a DM went out when it did not.
 */
export async function emitNotification(input: EmitInput, origin = "https://charsi-app.vercel.app"): Promise<EmitResult> {
  const delivered = { discordDm: false, email: false };
  const body = input.body ?? "";
  const link = input.link ?? "";
  const thumbnailUrl = input.thumbnailUrl?.trim() && /^https?:\/\//.test(input.thumbnailUrl.trim()) ? input.thumbnailUrl.trim() : null;
  let created = false;
  let degraded = false;
  try {
    const inserted = await insertNotificationRow(input, body, link, thumbnailUrl);
    created = inserted.created;
    degraded = inserted.degraded;
  } catch (error) {
    if (isDbNotSetupError(error)) {
      // The bell row is the source of truth — without it nothing is
      // attempted, so log the miss instead of swallowing it. The
      // caller tells the user plainly (setup issue, not a Discord
      // failure) instead of blaming the DM.
      console.error("[notifications] not set up — no bell row, DM, or email attempted", { userId: input.userId, type: input.type, refType: input.refType ?? null, refId: input.refId ?? null });
      return { created: false, notSetup: true, delivered };
    }
    if (isInvalidUuidError(error)) {
      // 22P02: the production notifications.user_id is still a uuid
      // column (migration 049 not applied) — a TEXT snowflake cannot
      // be stored in it. Same outcome as notSetup, logged distinctly
      // so the fix (apply 049) is obvious, not a Discord mystery.
      console.error("[notifications] schema mismatch — notifications.user_id is uuid, apply migration 049", { userId: input.userId, type: input.type });
      return { created: false, notSetup: true, delivered };
    }
    throw error;
  }
  if (!created) {
    // No ref key to dedupe on (no refType/refId given) means the insert
    // above always returns a row; created false here is a true
    // duplicate — nothing more to send.
    return { created: false, duplicate: true, delivered };
  }
  if (degraded) {
    console.error("[notifications] degraded write — ref columns missing, apply migration 049", { userId: input.userId, type: input.type });
  }
  const prefs = await getNotificationPreferences(input.userId).catch((): NotificationPreferences => ({ ...DEFAULT_NOTIFICATION_PREFERENCES, mutedTypes: [] }));
  if (prefs.mutedTypes.includes(input.type)) return { created: true, degraded: degraded || undefined, delivered };
  const skip = new Set(input.skipChannels ?? []);
  const absoluteLink = link.startsWith("http") ? link : `${origin}${link}`;
  let dmError: string | undefined;
  if (prefs.discordDm && !skip.has("discord") && discordConfigured()) {
    // Big tappable target (Dec 25, ~01:30am): a "View on Charsi" link
    // button rides with the embed, not just an inline text link.
    const dm = await sendDiscordDM(
      input.userId,
      [buildNotificationDMEmbed({ title: input.title, body, link: absoluteLink, thumbnailUrl })],
      link ? buildNotificationDMComponents(absoluteLink) : undefined,
    ).catch(() => ({ configured: false, ok: false, error: "The Discord send failed." }));
    delivered.discordDm = dm.ok;
    if (!dm.ok) {
      dmError = dm.error ?? "Discord did not accept the DM.";
      console.error("[notifications] Discord DM failed", { userId: input.userId, type: input.type, error: dmError });
    }
  } else if (prefs.discordDm && !skip.has("discord") && !discordConfigured()) {
    dmError = "The Charsi bot is not configured to send DMs.";
  }
  if (!skip.has("email") && emailConfigured()) {
    const address = await notificationEmailFor(input.userId);
    const wantsEmail = input.emailMode === "transactional" ? address !== null : prefs.email && address !== null;
    if (wantsEmail && address) {
      const email = input.email ?? {
        subject: input.title,
        text: link ? `${body}\n\n${absoluteLink}` : body,
        html: `${thumbnailUrl ? `<p><img src="${escapeHtmlAttr(thumbnailUrl)}" alt="" width="120" style="display:block;width:120px;height:auto;border-radius:8px;" /></p>` : ""}<p>${escapeHtmlText(body)}</p>${
          link
            ? `<p><a href="${escapeHtmlAttr(absoluteLink)}" style="display:block;padding:14px 16px;min-height:48px;background:#14110e;color:#f3ecdf;text-align:center;font-size:16px;font-weight:600;border-radius:10px;text-decoration:none;">View on Charsi →</a></p>`
            : ""
        }`,
      };
      const result = await sendEmail({ to: address, ...email }).catch(() => ({ configured: true, ok: false }));
      delivered.email = result.ok === true;
      if (!delivered.email) {
        console.error("[notifications] email failed", { userId: input.userId, type: input.type });
      }
    }
  }
  // Browser push fans out here in slice 22 part 2 (web-push); the push
  // preference column already exists, but no subscription can exist
  // yet, so nothing is silently skipped.
  return { created: true, degraded: degraded || undefined, dmError, delivered };
}

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 22P02 (invalid_text_representation): a TEXT snowflake was sent to a uuid column — production drift, migration 049 is the fix. */
function isInvalidUuidError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "22P02";
}

/**
 * Insert the notification row. The image_url column arrives with
 * migration 042 — until it is applied, the first insert fails with
 * 42703 (undefined column) and the row is retried without it, so
 * delivery never silently stops for a missing column. A missing
 * table (42P01) still reports notSetup, as before.
 *
 * The Dec 25 production check found a worse drift: the production
 * table has NO ref_type / ref_id columns AND no link column at all,
 * so the full insert (and its ON CONFLICT on those columns) throws
 * 42703 and the old code reported notSetup — no bell, no DM, no
 * email, ever. The fallback below keeps delivery alive until
 * migration 049 adds the columns: without ref columns there is no
 * dedupe key, so the row is written plainly and the result reports
 * degraded. A duplicate event may then notify twice — visibly wrong,
 * but far better than silently never notifying; applying migration
 * 049 ends it.
 */
async function insertNotificationRow(
  input: EmitInput,
  body: string,
  link: string,
  thumbnailUrl: string | null,
): Promise<{ created: boolean; degraded: boolean }> {
  const params = [input.userId, input.type, input.title, body, link, input.refType ?? null, input.refId ?? null];
  const isUndefinedColumn = (error: unknown): boolean =>
    typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42703";
  // Bare ON CONFLICT DO NOTHING (no target): it dedupes on whatever
  // unique index exists — the partial event key when migration 035/049
  // applied it — and never fails with 42P01 when the index itself is
  // the missing piece. The only other unique index is the fresh-uuid
  // primary key, which can never conflict.
  try {
    const row = await dbOne<{ id: string }>(
      `INSERT INTO notifications (user_id, type, title, body, link, ref_type, ref_id, image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [...params, thumbnailUrl],
    );
    return { created: row !== null, degraded: false };
  } catch (error) {
    if (!isUndefinedColumn(error)) throw error;
  }
  // A column is missing — narrow down which one, cheapest first.
  // No image_url (pre-042): same insert without it, dedupe intact.
  try {
    const row = await dbOne<{ id: string }>(
      `INSERT INTO notifications (user_id, type, title, body, link, ref_type, ref_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      params,
    );
    return { created: row !== null, degraded: false };
  } catch (error) {
    if (!isUndefinedColumn(error)) throw error;
  }
  // No ref_type / ref_id (production drift, pre-049): plain insert,
  // no dedupe possible. Try with the thumbnail first, then without.
  try {
    const row = await dbOne<{ id: string }>(
      `INSERT INTO notifications (user_id, type, title, body, link, image_url) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [input.userId, input.type, input.title, body, link, thumbnailUrl],
    );
    return { created: row !== null, degraded: true };
  } catch (error) {
    if (!isUndefinedColumn(error)) throw error;
    const row = await dbOne<{ id: string }>(
      `INSERT INTO notifications (user_id, type, title, body, link) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.userId, input.type, input.title, body, link],
    );
    return { created: row !== null, degraded: true };
  }
}

export async function listNotifications(
  userId: string,
  options: { limit?: number; unreadOnly?: boolean } = {},
): Promise<NotificationRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  try {
    // Unread = since the last visit (see countUnreadNotifications):
    // created after last_seen_at and not individually marked read.
    // No last-seen row yet (never opened the bell) falls back to the
    // per-row flag alone, so nothing is hidden.
    const lastSeen = options.unreadOnly ? await getLastSeenAt(userId) : null;
    const unreadClause = !options.unreadOnly
      ? ""
      : lastSeen
        ? "AND is_read = FALSE AND created_at > $3"
        : "AND is_read = FALSE";
    const params: (string | number)[] = [userId, limit];
    if (lastSeen) params.push(lastSeen);
    // The image_url column arrives with migration 042 — until it is
    // applied, the select fails with 42703 and the bell would read as
    // empty, so retry without the column instead of returning nothing.
    let rows: NotificationDbRow[];
    try {
      rows = await dbQuery<NotificationDbRow>(
        `SELECT ${NOTIFICATION_COLS} FROM notifications WHERE user_id = $1 ${unreadClause} ORDER BY created_at DESC LIMIT $2`,
        params,
      );
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42703") {
        rows = await dbQuery<NotificationDbRow>(
          `SELECT ${NOTIFICATION_COLS_LEGACY} FROM notifications WHERE user_id = $1 ${unreadClause} ORDER BY created_at DESC LIMIT $2`,
          params,
        );
      } else {
        throw error;
      }
    }
    return rows.map(toRow);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * The user's last bell visit, or null when they never opened it (or
 * migration 035 is not applied yet). Null means "everything unread
 * counts" — never hide notifications for lack of a row.
 */
async function getLastSeenAt(userId: string): Promise<string | null> {
  try {
    const row = await dbOne<{ last_seen_at: Date | string }>(
      `SELECT last_seen_at FROM notification_last_seen WHERE user_id = $1`,
      [userId],
    );
    if (!row) return null;
    return row.last_seen_at instanceof Date ? row.last_seen_at.toISOString() : String(row.last_seen_at);
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * The bell's number (Dan, Dec 25 ~00:15am): notifications NEW SINCE
 * THE USER'S LAST VISIT — created after last_seen_at, and not
 * individually marked read. Opening the bell stamps last_seen_at
 * (markAllNotificationsRead), which resets this to zero. A
 * notification that arrives while the bell is open stays unread
 * until it is clicked or the bell is opened again.
 */
export async function countUnreadNotifications(userId: string): Promise<number> {
  try {
    const lastSeen = await getLastSeenAt(userId);
    const row = lastSeen
      ? await dbOne<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM notifications WHERE user_id = $1 AND is_read = FALSE AND created_at > $2`,
          [userId, lastSeen],
        )
      : await dbOne<{ count: string }>(`SELECT COUNT(*)::text AS count FROM notifications WHERE user_id = $1 AND is_read = FALSE`, [userId]);
    return Number(row?.count ?? 0);
  } catch (error) {
    if (isDbNotSetupError(error)) return 0;
    throw error;
  }
}

export async function markNotificationRead(userId: string, id: string): Promise<boolean> {
  try {
    const row = await dbOne<{ id: string }>(`UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId]);
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/**
 * Mark the whole feed read — and stamp the visit (Dan, Dec 25
 * ~00:15am): opening the bell sets last_seen_at = now, so the bell's
 * "since last visit" count resets to zero. The per-row flag is set
 * too, so the center's read dots and the unread-only list agree.
 * The last-seen upsert is best-effort when the table is missing; the
 * row update below then answers 0 the same way it always did.
 */
export async function markAllNotificationsRead(userId: string): Promise<number> {
  try {
    await dbOne<{ user_id: string }>(
      `INSERT INTO notification_last_seen (user_id, last_seen_at) VALUES ($1, now())
       ON CONFLICT (user_id) DO UPDATE SET last_seen_at = now() RETURNING user_id`,
      [userId],
    ).catch(() => null);
    const rows = await dbQuery<{ id: string }>(`UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND is_read = FALSE RETURNING id`, [userId]);
    return rows.length;
  } catch (error) {
    if (isDbNotSetupError(error)) return 0;
    throw error;
  }
}

// --- Saved searches (DEPRECATED Dec 25, ~02:53am — see SavedSearch above) ---

type SavedSearchDbRow = {
  id: string;
  user_id: string;
  name: string;
  target_type: string | null;
  card_id: string | null;
  query: string;
  max_price_cents: number | null;
  print_slug: string | null;
  grade_company: string | null;
  grade: string | null;
  condition: string | null;
  notify_new: boolean;
  notify_sold: boolean;
  created_at: Date;
};

function toSavedSearch(row: SavedSearchDbRow): SavedSearch {
  const targetType = row.target_type === "pack" || row.target_type === "box" ? row.target_type : "card";
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    targetType,
    cardId: row.card_id,
    query: row.query,
    maxPriceCents: row.max_price_cents,
    printSlug: row.print_slug ?? "",
    gradeCompany: row.grade_company,
    grade: row.grade,
    condition: row.condition,
    notifyNew: row.notify_new,
    notifySold: row.notify_sold,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

const SAVED_SEARCH_COLS =
  `id, user_id AS "userId", name, target_type AS "targetType", card_id AS "cardId", query, max_price_cents AS "maxPriceCents", print_slug AS "printSlug", grade_company AS "gradeCompany", grade, condition, notify_new AS "notifyNew", notify_sold AS "notifySold", created_at AS "createdAt"`;

export async function listSavedSearches(userId: string): Promise<SavedSearch[]> {
  try {
    const rows = await dbQuery<SavedSearchDbRow>(`SELECT ${SAVED_SEARCH_COLS} FROM saved_searches WHERE user_id = $1 ORDER BY created_at DESC`, [userId]);
    return rows.map(toSavedSearch);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** All notify_new searches across users, for the instant match at publish time. Bounded — the matcher is a scan, not a per-user lookup. */
export async function listActiveSavedSearches(limit = 500): Promise<SavedSearch[]> {
  try {
    const rows = await dbQuery<SavedSearchDbRow>(
      `SELECT ${SAVED_SEARCH_COLS} FROM saved_searches WHERE notify_new = TRUE ORDER BY created_at ASC LIMIT $1`,
      [limit],
    );
    return rows.map(toSavedSearch);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** All notify_sold searches across users, for the sale hook. */
export async function listSaleSavedSearches(limit = 500): Promise<SavedSearch[]> {
  try {
    const rows = await dbQuery<SavedSearchDbRow>(
      `SELECT ${SAVED_SEARCH_COLS} FROM saved_searches WHERE notify_sold = TRUE ORDER BY created_at ASC LIMIT $1`,
      [limit],
    );
    return rows.map(toSavedSearch);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

export function parseSavedSearchInput(input: { name?: unknown; targetType?: unknown; cardId?: unknown; query?: unknown; maxPriceCents?: unknown; printSlug?: unknown; gradeCompany?: unknown; grade?: unknown; condition?: unknown; notifyNew?: unknown; notifySold?: unknown }): {
  name: string;
  targetType: "card" | "pack" | "box";
  cardId: string | null;
  query: string;
  maxPriceCents: number | null;
  printSlug: string;
  gradeCompany: string | null;
  grade: string | null;
  condition: string | null;
  notifyNew: boolean;
  notifySold: boolean;
} | null {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  if (!name) return null;
  const targetType = input.targetType === "pack" || input.targetType === "box" ? input.targetType : "card";
  const cardId = typeof input.cardId === "string" && input.cardId.trim() ? input.cardId.trim().slice(0, 80) : null;
  const query = typeof input.query === "string" ? input.query.trim().slice(0, 200) : "";
  if (!cardId && !query) return null;
  let maxPriceCents: number | null = null;
  if (typeof input.maxPriceCents === "number" && Number.isFinite(input.maxPriceCents) && input.maxPriceCents > 0) {
    maxPriceCents = Math.floor(input.maxPriceCents);
  }
  // Print filter: a valid slug only ('reverse-holo'). Anything else
  // (free text, caps, spaces) is dropped to '' — every print — not
  // guessed, so a typo never silently narrows the watch.
  const printSlug = asPrintSlug(typeof input.printSlug === "string" ? input.printSlug.trim().toLowerCase() : input.printSlug) ?? "";
  // Grade filter: only meaningful as a pair (company + grade). A lone
  // grade without a company, or vice versa, is dropped, not guessed.
  const gradeCompanyRaw = typeof input.gradeCompany === "string" ? input.gradeCompany.trim().toUpperCase().slice(0, 20) : "";
  const gradeRaw = typeof input.grade === "string" ? input.grade.trim().slice(0, 20) : "";
  const gradeCompany = gradeCompanyRaw && gradeRaw ? gradeCompanyRaw : null;
  const grade = gradeCompanyRaw && gradeRaw ? gradeRaw : null;
  const condition = typeof input.condition === "string" && input.condition.trim() ? input.condition.trim().slice(0, 40) : null;
  return {
    name,
    targetType,
    cardId,
    query,
    maxPriceCents,
    printSlug,
    gradeCompany,
    grade,
    condition,
    notifyNew: input.notifyNew !== false,
    notifySold: input.notifySold === true,
  };
}

export async function createSavedSearch(userId: string, input: ReturnType<typeof parseSavedSearchInput> & object): Promise<SavedSearch | null> {
  if (!input) return null;
  try {
    const row = await dbOne<SavedSearchDbRow>(
      `INSERT INTO saved_searches (user_id, name, target_type, card_id, query, max_price_cents, print_slug, grade_company, grade, condition, notify_new, notify_sold)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${SAVED_SEARCH_COLS}`,
      [userId, input.name, input.targetType, input.cardId, input.query, input.maxPriceCents, input.printSlug, input.gradeCompany, input.grade, input.condition, input.notifyNew, input.notifySold],
    );
    return row ? toSavedSearch(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

export async function deleteSavedSearch(userId: string, id: string): Promise<boolean> {
  try {
    const row = await dbOne<{ id: string }>(`DELETE FROM saved_searches WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId]);
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

export type SearchableListing = {
  cardId: string;
  cardName: string;
  printLabel: string;
  /** Print slug ('reverse-holo'), '' when unknown — a print-scoped search only matches its own slug. */
  printSlug?: string;
  priceCents: number;
  /** Grading on the listing, null for a raw copy. */
  company?: string | null;
  grade?: string | null;
  /** Raw condition (wear), null for a graded copy. */
  wear?: string | null;
};

/**
 * Pure: does a saved search match this listing? A card-scoped search
 * only matches that card; a free-text query needs every word (longer
 * than one letter) to appear in the card name or print label; a max
 * price caps it. A listing with no price (0) passes the cap — there is
 * nothing to compare.
 *
 * Watchbird filters (Dan, Dec 24 ~11:48pm): a grade filter matches
 * only listings at that company + grade (case-insensitive company);
 * a condition filter matches only raw listings whose wear equals it
 * (case-insensitive) — a graded listing never matches a condition
 * filter, because a slab has no condition. A print filter matches
 * only listings at that print slug ('reverse-holo'); a blank print
 * watches every print. A non-card target never matches: packs and
 * boxes are not built yet, and a watch must not pretend it fired.
 *
 * Naming note: collectors say "Gold Star" but the catalog names those
 * cards "Star" (Espeon Star, POP Series 5) — the query normalizes
 * "gold star" / "goldstar" to "star" so a saved search for the name
 * Dan actually uses still matches.
 */
export function savedSearchMatchesListing(
  search: Pick<SavedSearch, "targetType" | "cardId" | "query" | "maxPriceCents" | "printSlug" | "gradeCompany" | "grade" | "condition">,
  listing: SearchableListing,
): boolean {
  if (search.targetType !== "card") return false;
  if (search.cardId && listing.cardId !== search.cardId) return false;
  if (search.printSlug && (listing.printSlug ?? "") !== search.printSlug) return false;
  if (search.gradeCompany || search.grade) {
    if (!listing.company || !listing.grade) return false;
    if (search.gradeCompany && listing.company.toUpperCase() !== search.gradeCompany.toUpperCase()) return false;
    if (search.grade && listing.grade.trim() !== search.grade.trim()) return false;
  }
  if (search.condition) {
    if (!listing.wear) return false;
    if (listing.wear.trim().toLowerCase() !== search.condition.trim().toLowerCase()) return false;
  }
  const haystack = `${listing.cardName} ${listing.printLabel}`.toLowerCase();
  const normalizedQuery = search.query.toLowerCase().replace(/gold\s*star/g, "star");
  const words = normalizedQuery.split(/\s+/).filter((word) => word.length > 1);
  for (const word of words) {
    if (!haystack.includes(word)) return false;
  }
  if (search.maxPriceCents != null && listing.priceCents > 0 && listing.priceCents > search.maxPriceCents) return false;
  return true;
}

/** One observed sale, in the shape the watch pipeline consumes. */
export type WatchedSale = {
  /** Stable dedupe id for the sale (house item id, or charsi:<orderId>). */
  itemId: string;
  cardId: string;
  cardName: string;
  printSlug: string;
  /** Grading on the sold copy, null for a raw copy. */
  gradeCompany: string | null;
  grade: string | null;
  /** Raw condition of the sold copy, null for a graded copy. */
  conditionRaw: string | null;
  priceCents: number;
  /** ISO timestamp the sale happened (null = unknown, treat as now). */
  soldAt: string | null;
  /** Where the sale can be seen — the link Dan wants kept forever. */
  url: string | null;
  marketplace: string;
  /** Set name / number from the catalog (Dec 25, ~01:28am — rich sale alerts). Absent when unknown, never invented. */
  setName?: string;
  setNumber?: string;
  /** Thumbnail for the alert: the sold listing's photo, else the catalog art. */
  thumbnailUrl?: string | null;
};

/**
 * Pure: parse a price_sales grade_scope back into company + grade.
 * "PSA-9" → { company: "PSA", grade: "9" }; "raw" → nulls.
 */
export function parseGradeScope(gradeScope: string | null): { company: string | null; grade: string | null } {
  if (!gradeScope || gradeScope === "raw") return { company: null, grade: null };
  const sep = gradeScope.indexOf("-");
  if (sep <= 0) return { company: null, grade: null };
  return { company: gradeScope.slice(0, sep).toUpperCase(), grade: gradeScope.slice(sep + 1) };
}

/** The last recorded sale for the same card/grade before this one — the comparison point in a sale alert. */
export type PreviousSale = {
  priceCents: number;
  /** ISO timestamp, or null when the stored row has no date. */
  soldAt: string | null;
  marketplace: string;
};

/**
 * Pure: the body of a sale alert. Dan, Dec 25 ~00:00: the alert is
 * not just "this sold for $X" — it carries the previous sale for the
 * same card/grade alongside it, price and date, so the user instantly
 * sees increase vs decrease from the two numbers. No arrow, no
 * percent — the two numbers imply it. No previous sale on record:
 * the sentence is omitted, not faked.
 */
export function formatSaleAlertBody(sale: WatchedSale, previous: PreviousSale | null): string {
  // Rich identity (Dec 25, ~01:28am): name, set and number, print,
  // grade — the same shape as the listing alerts, so a sale of one
  // Rayquaza never reads as just "Rayquaza sold for $X".
  const set = [sale.setName, sale.setNumber ? `#${sale.setNumber}` : ""].filter(Boolean).join(" ");
  const head = set ? `${sale.cardName} — ${set}` : sale.cardName;
  const grade = sale.gradeCompany && sale.grade ? `${sale.gradeCompany} ${sale.grade}` : null;
  const label = [head, sale.printSlug ? printLabel(sale.printSlug) : null, grade].filter(Boolean).join(" · ");
  const base = `${label} sold for $${(sale.priceCents / 100).toFixed(2)} on ${sale.marketplace}.`;
  if (!previous) return base;
  const soldMs = previous.soldAt ? Date.parse(previous.soldAt) : Number.NaN;
  const date = Number.isFinite(soldMs)
    ? new Date(soldMs).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : null;
  return `${base} Last sold $${(previous.priceCents / 100).toFixed(2)}${date ? ` on ${date}` : ""}.`;
}

/**
 * The previous sale for the same card + print + grade scope, from the
 * same deduped price_sales store the sale itself just landed in. The
 * new sale's own row is excluded (it was just inserted), and only
 * sales that happened before this one count — a later-dated row is
 * not "previous". No window cap: the store keeps sales forever, so
 * the previous sale for a vintage card may be years old. Best-effort:
 * a missing table or any lookup failure returns null, and the alert
 * goes out without the comparison instead of not going out at all.
 */
export async function getPreviousSale(sale: WatchedSale): Promise<PreviousSale | null> {
  try {
    const scope = gradeScope(sale.gradeCompany && sale.grade ? { company: sale.gradeCompany, grade: sale.grade } : null);
    const key = printKey(sale.cardId, sale.printSlug);
    const row = await dbOne<{ price_cents: number; sold_at: Date | string | null; marketplace: string }>(
      `SELECT price_cents, sold_at, marketplace FROM price_sales
       WHERE card_id = $1 AND print_key = $2 AND grade_scope = $3 AND item_id <> $4
         AND ($5::timestamptz IS NULL OR sold_at < $5::timestamptz)
       ORDER BY sold_at DESC NULLS LAST LIMIT 1`,
      [sale.cardId, key, scope, sale.itemId, sale.soldAt],
    );
    if (!row) return null;
    return {
      priceCents: row.price_cents,
      soldAt: row.sold_at instanceof Date ? row.sold_at.toISOString() : (row.sold_at ?? null),
      marketplace: row.marketplace,
    };
  } catch {
    return null;
  }
}

/**
 * Pure: does a saved search with notify_sold match this sale? Same
 * filters as the listing matcher (card / query / max price / grade /
 * condition), plus FORWARD-ONLY: the sale must have happened at or
 * after the search was created. A sale that predates the watch is the
 * past — the watchbird never digs into it.
 */
export function savedSearchMatchesSale(
  search: Pick<SavedSearch, "targetType" | "cardId" | "query" | "maxPriceCents" | "printSlug" | "gradeCompany" | "grade" | "condition" | "createdAt">,
  sale: WatchedSale,
): boolean {
  if (sale.soldAt) {
    const soldMs = Date.parse(sale.soldAt);
    const createdMs = Date.parse(search.createdAt);
    if (Number.isFinite(soldMs) && Number.isFinite(createdMs) && soldMs < createdMs) return false;
  }
  return savedSearchMatchesListing(search, {
    cardId: sale.cardId,
    cardName: sale.cardName,
    printLabel: printLabel(sale.printSlug),
    printSlug: sale.printSlug,
    priceCents: sale.priceCents,
    company: sale.gradeCompany,
    grade: sale.grade,
    wear: sale.conditionRaw,
  });
}

/**
 * Pure: does a wishlist favorite match this sale? Card + print (a
 * blank printSlug watches every print) + grade scope + max price, plus
 * FORWARD-ONLY against the favorite's addedAt: a sale that predates
 * the watch is the past.
 */
export function favoriteMatchesSale(
  favorite: Favorite,
  sale: WatchedSale,
  addedAtMs: number | null,
): boolean {
  // A wishlist copy with "notify me when one sells" off never alerts
  // on a sale — the copy stays on the wishlist, it just stays quiet.
  // Absent means on (only an explicit false silences it).
  if (favorite.notifySold === false) return false;
  if (sale.soldAt && addedAtMs != null) {
    const soldMs = Date.parse(sale.soldAt);
    if (Number.isFinite(soldMs) && soldMs < addedAtMs) return false;
  }
  if (favorite.cardId !== sale.cardId) return false;
  if (favorite.printSlug && favorite.printSlug !== sale.printSlug) return false;
  if (favorite.grade) {
    if (!sale.gradeCompany || !sale.grade) return false;
    if (favorite.grade.company.toUpperCase() !== sale.gradeCompany.toUpperCase()) return false;
    if (favorite.grade.grade !== sale.grade) return false;
  }
  if (favorite.maxPriceCents != null && sale.priceCents > 0 && sale.priceCents > favorite.maxPriceCents) return false;
  return true;
}

// --- Instant watcher matching (Charsi-native, spec §25) ---

export type WatcherMatchResult = {
  favoriteNotified: number;
  /** Always 0 now — saved searches are gone (Dec 25, ~02:53am). Kept so callers don't churn; delete with the saved-search block. */
  searchNotified: number;
  notSetup: boolean;
};

/**
 * Rich identity for one Charsi listing (Dec 25, ~01:28am): the card's
 * name + set + number from the catalog, the copy's grade ("PSA 8", or
 * "Raw"), and the listing's own photo first with the catalog art
 * behind it. Never invents a set or number — an unresolvable card
 * keeps its stored name and no set. Best-effort: a missing catalog or
 * a failed photo read still returns a usable title.
 */
export async function enrichListingIdentity(listing: RecentListing & { cardName: string }): Promise<{ title: string; thumbnailUrl: string | null }> {
  const gradeLabel = listing.company && listing.grade ? `${listing.company} ${listing.grade}` : "Raw";
  let title = listing.cardName;
  let thumbnailUrl: string | null = null;
  try {
    const catalog = getCatalog();
    const raw = catalog.cards.find((card) => card.id === listing.cardId);
    if (raw) {
      const pub = toPublic(catalog, raw);
      const set = [pub.setName, pub.number ? `#${pub.number}` : ""].filter(Boolean).join(" ");
      title = set ? `${pub.name} — ${set}` : pub.name;
      thumbnailUrl = pub.small ?? null;
    }
  } catch {
    // No catalog — the title stays the stored card name.
  }
  const print = listing.printSlug ? printLabel(listing.printSlug) : null;
  title = [title, print, gradeLabel].filter(Boolean).join(" · ");
  try {
    const photos = await getListingPhotoUrls([listing.id]);
    thumbnailUrl = photos.get(listing.id) ?? thumbnailUrl;
  } catch {
    // Photo read failed — the catalog art (or nothing) still stands.
  }
  return { title, thumbnailUrl };
}

/**
 * Rich identity for one observed sale (Dec 25, ~01:28am): set +
 * number from the catalog and a thumbnail — the sold listing's own
 * photo for a Charsi sale, else the catalog art. Never invents a set
 * or number. Best-effort: a missing catalog or a failed photo read
 * leaves the sale as it was.
 */
async function enrichWatchedSale(sale: WatchedSale): Promise<WatchedSale> {
  let setName: string | undefined;
  let setNumber: string | undefined;
  let cardName = sale.cardName;
  let thumbnailUrl: string | null = sale.thumbnailUrl ?? null;
  try {
    const catalog = getCatalog();
    const raw = catalog.cards.find((card) => card.id === sale.cardId);
    if (raw) {
      const pub = toPublic(catalog, raw);
      // English display name (Dec 25, ~01:43am): the alias, never the
      // raw native name — a sale alert must read "Shining Mew", not
      // "ひかるミュウ".
      cardName = pub.name;
      setName = pub.setName;
      setNumber = pub.number;
      thumbnailUrl = thumbnailUrl ?? pub.small ?? null;
    }
  } catch {
    // No catalog — the sale keeps its stored name and no set.
  }
  if (sale.marketplace === "charsi" && sale.url) {
    const match = /\/listings\/([A-Za-z0-9_-]+)/.exec(sale.url);
    if (match) {
      try {
        const photos = await getListingPhotoUrls([match[1]]);
        thumbnailUrl = photos.get(match[1]) ?? thumbnailUrl;
      } catch {
        // Photo read failed — the catalog art still stands.
      }
    }
  }
  return { ...sale, cardName, setName: setName ?? sale.setName, setNumber: setNumber ?? sale.setNumber, thumbnailUrl };
}

/**
 * The instant hook: a listing just went active — tell everyone
 * watching it, right now, instead of waiting for the daily cron.
 * Favorites match through the same matcher + dedupe table the cron
 * uses (matchNewListings + recordSentAlerts), so the cron never
 * re-sends what this already sent. Saved searches match on card /
 * query / max price. Best-effort — never throws.
 */
export async function notifyWatchersForListing(
  listing: RecentListing & { cardName: string; wear?: string | null },
  origin: string,
): Promise<WatcherMatchResult> {
  const result: WatcherMatchResult = { favoriteNotified: 0, searchNotified: 0, notSetup: false };
  // Priceless listings carry priceCents null (Best Offer, migration
  // 031) — treat as 0 here; the bodies below already say "price not
  // shown" for 0, and the matchers treat 0 as "nothing to compare".
  const priceCents = listing.priceCents ?? 0;
  // Rich identity (Dec 25, ~01:28am): set + number from the catalog,
  // the copy's grade, and the listing's own photo first with the
  // catalog art behind it. Computed once, shared by the favorite emit
  // below. (Saved searches are gone — Dec 25, ~02:53am — the wishlist
  // is the only watch, so there is no second emit.)
  const { title: richTitle, thumbnailUrl } = await enrichListingIdentity(listing);
  const body = `${richTitle} — ${priceCents > 0 ? `$${(priceCents / 100).toFixed(2)}` : "price not shown"} from ${listing.sellerName}.`;
  try {
    // Favorites (wishlist) — one notification per watcher, deduped by
    // the (user, favorite_listing, listing, id) event key.
    const wishlists = await listAllInBucket("wishlists").catch(() => []);
    const byUser = new Map(wishlists.map((entry) => [entry.userId, entry.entries]));
    for (const [userId, entries] of byUser) {
      try {
        if (userId === listing.sellerId) continue;
        const favorites = favoritesFromEntries(entries);
        if (favorites.length === 0) continue;
        const sentIds = await getSentListingIds(userId, [listing.id]).catch(() => new Set<string>());
        const matched = matchNewListings(favorites, [listing], sentIds, new Date(Date.parse(listing.createdAt) - 60_000));
        if (matched.length === 0) continue;
        const emitted = await emitNotification(
          {
            userId,
            type: "favorite_listing",
            title: `New listing for your wishlist: ${richTitle}`,
            body,
            link: `/listings/${listing.id}`,
            thumbnailUrl,
            refType: "listing",
            refId: listing.id,
          },
          origin,
        );
        if (emitted.created) {
          result.favoriteNotified += 1;
          await recordSentAlerts(userId, [listing.id]).catch(() => undefined);
        } else if (emitted.notSetup) {
          result.notSetup = true;
        }
      } catch {
        // One bad watcher never stops the rest.
      }
    }
  } catch (error) {
    if (isDbNotSetupError(error)) return { favoriteNotified: 0, searchNotified: 0, notSetup: true };
    // Anything else (wishlist store down, catalog missing) is also
    // best-effort — the publish already landed.
  }
  return result;
}

/**
 * The sale hook: a card just sold — tell everyone watching it, right
 * now. Watches are the watchbird (Dan, Dec 24 ~11:48pm): a wishlist
 * favorite IS a watch — it fires `favorite_sale`. Forward-only is
 * enforced inside the matchers, so a sale that predates the watch
 * never pings. One sale → one row per watcher (dedupe key: user
 * favorite_sale + sale id). Saved searches are gone (Dec 25,
 * ~02:53am) — the wishlist is the only watch, so there is no
 * saved-search emit here anymore. Best-effort — never throws.
 *
 * Cadence (Dan, Dec 24 ~11:49pm, reaffirmed ~11:54pm): this hook is
 * the event-driven path — Charsi sales fire it instantly at payment;
 * house sales fire it at ingest (storeCanonicalSales). On Discord
 * the gateway worker is the real-time path (MESSAGE_CREATE → draft
 * immediately) and the 15-min pull is only the backstop. eBay stays
 * spaced out (15-minute favorites-alerts cron; the hourly chat
 * scanner is the other eBay path) — never trade speed for getting
 * blocked. No throttling: a hot card selling often means a chatty
 * bot, and that is expected.
 */
export async function notifyWatchersForSaleRecord(
  sale: WatchedSale,
  origin: string = "https://charsi-app.vercel.app",
): Promise<{ favoriteNotified: number; searchNotified: number; notSetup: boolean }> {
  const result = { favoriteNotified: 0, searchNotified: 0, notSetup: false };
  try {
    // One lookup per sale, shared by every watcher: the previous sale
    // for this card/grade, so each alert can show "$X, last sold $Y
    // on [date]". Best-effort — null just means no comparison line.
    const previous = await getPreviousSale(sale).catch(() => null);
    // Rich identity (Dec 25, ~01:28am): set + number and a thumbnail
    // for the sale, resolved once and shared by the favorite emit.
    // The catalog art is the fallback; a Charsi sale also tries the
    // sold listing's own photo first. The previous-sale comparison
    // sentence stays exactly as before.
    const enrichedSale = await enrichWatchedSale(sale);
    const body = formatSaleAlertBody(enrichedSale, previous);
    // Favorites (wishlist) — a favorite is a watch on that card.
    const wishlists = await listAllInBucket("wishlists").catch(() => []);
    for (const entry of wishlists) {
      try {
        const favorites = favoritesFromEntries(entry.entries);
        if (favorites.length === 0) continue;
        // Forward-only per favorite: the earliest addedAt of any
        // wishlist entry that produced this favorite key. The key
        // formula matches favoritesFromEntries exactly, so the lookup
        // lines up with the favorites it produced.
        const addedAtByKey = new Map<string, number>();
        for (const raw of entry.entries) {
          const gradeKey = raw.kind === "graded" && raw.company && raw.grade ? `${raw.company.toUpperCase()}${raw.grade}` : "";
          const key = `${raw.cardId}::${raw.printing ?? ""}::${gradeKey}::${typeof raw.maxPriceCents === "number" ? raw.maxPriceCents : ""}`;
          const added = typeof raw.addedAt === "number" ? raw.addedAt : null;
          if (added != null && (!addedAtByKey.has(key) || added < addedAtByKey.get(key)!)) addedAtByKey.set(key, added);
        }
        const matched = favorites.filter((favorite) => {
          const key = `${favorite.cardId}::${favorite.printSlug}::${favorite.grade ? `${favorite.grade.company}${favorite.grade.grade}` : ""}::${favorite.maxPriceCents ?? ""}`;
          return favoriteMatchesSale(favorite, sale, addedAtByKey.get(key) ?? null);
        });
        if (matched.length === 0) continue;
        const emitted = await emitNotification(
          {
            userId: entry.userId,
            type: "favorite_sale",
            title: `A card on your wishlist just sold: ${enrichedSale.cardName}`,
            body,
            link: ebaySoldItemUrl(sale.url) ?? "/notifications",
            thumbnailUrl: enrichedSale.thumbnailUrl ?? null,
            refType: "favorite_sale",
            refId: `${entry.userId}::${sale.itemId}`,
          },
          origin,
        );
        if (emitted.created) result.favoriteNotified += 1;
        else if (emitted.notSetup) result.notSetup = true;
      } catch {
        // One bad watcher never stops the rest.
      }
    }
  } catch (error) {
    if (isDbNotSetupError(error)) return { favoriteNotified: 0, searchNotified: 0, notSetup: true };
  }
  return result;
}

/**
 * Charsi-native sale entry: a listing just sold on Charsi. Builds the
 * WatchedSale record and fans out through notifyWatchersForSaleRecord.
 * orderId makes the dedupe key stable across webhook redelivery.
 */
export async function notifyWatchersForSale(
  listing: RecentListing & { cardName: string; wear?: string | null },
  amountCents: number,
  origin: string,
  orderId?: string,
): Promise<{ favoriteNotified: number; searchNotified: number; notSetup: boolean }> {
  return notifyWatchersForSaleRecord(
    {
      itemId: `charsi:${orderId ?? listing.id}`,
      cardId: listing.cardId,
      cardName: listing.cardName,
      printSlug: listing.printSlug,
      gradeCompany: listing.company ?? null,
      grade: listing.grade ?? null,
      conditionRaw: listing.wear ?? null,
      priceCents: amountCents,
      soldAt: new Date().toISOString(),
      url: `${origin}/listings/${listing.id}`,
      marketplace: "charsi",
    },
    origin,
  );
}
