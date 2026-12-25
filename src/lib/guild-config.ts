import { DatabaseUnavailableError, dbOne, dbQuery, isDbNotSetupError } from "./db";
import { fetchGuild, fetchGuildChannels, guildIconUrl } from "./discord-guild";
import { isSnowflake } from "./discord-scrape";

/**
 * Guild config — the §19.3 tenant model (slice 11, spec §16.3 + §26 A).
 *
 * DECISION: the tenant record IS the existing `discord_servers` row
 * (migration 011), extended in place by migration 019 — no separate
 * `tenants` / `guild_config` table. The row already is the per-guild
 * opt-in record the scrape and the marketplace filter read; a 1:1 side
 * table would be a join with no benefit, and Gemini's `tenants` name is
 * explicitly not the repo's table (spec §19.1). The guild-config object
 * on the row is:
 *   monitored channel IDs — discord_channels (migration 011, unchanged)
 *   role-gating rules — role_gating JSONB
 *   branding / storefront settings — branding JSONB
 *   active vertical schema — vertical (default 'pokemon_cards')
 *   billing / SaaS status — billing_status + pilot_started_at
 *   storefront opt-in — storefront_enabled
 *   enlisting owner — owner_id
 *
 * Billing (spec §17.3, decided Dec 23, superseding Dec 22's 1%): free
 * 30-day pilot, then $19/month server subscription + 2% per sale
 * through Charsi, paid by the seller. This slice stores the status
 * only. No payment collection, no Stripe subscription calls, no live
 * payments — that is slice 12, and Stripe stays test mode only.
 *
 * Degrade pattern (same as the scrape store): every read degrades when
 * migration 019 is not applied yet, so the site keeps working until Dan
 * pastes it into Neon. The test server is grandfathered (spec §17) — see
 * TEST_SERVER_GUILD_ID.
 */

/** The Charsi Discord app id (spec §2). The bot joins via its own authorize URL, never an invite link. */
export const DISCORD_APP_ID = "1572637928260374538";

/**
 * Bot install permissions: 18432 (Send Messages + Embed Links, spec §14)
 * + 1024 (Read Message History — the slice-7 scrape needs it, spec §15.1).
 */
export const BOT_INSTALL_PERMISSIONS = 19456;

/** "dan's server 2" — treated as already paying/enlisted, no sign-up needed (spec §17). */
export const TEST_SERVER_GUILD_ID = "1169678288780804176";

/** Free pilot length in days (spec §17.3). */
export const PILOT_DAYS = 30;

/** Server subscription once the pilot ends (spec §17.3). Display only — slice 12 collects it. */
export const SERVER_SUBSCRIPTION_MONTHLY_CENTS = 1900;
/** Per-sale take through Charsi (spec §17.3). Display only — slice 12 collects it. */
export const SERVER_PER_SALE_BPS = 200;

export const SERVER_CATEGORIES = [
  { id: "pokemon", label: "Pokémon" },
  { id: "magic", label: "Magic: The Gathering" },
  { id: "yugioh", label: "Yu-Gi-Oh!" },
  { id: "sports_cards", label: "Sports cards" },
  { id: "one_piece", label: "One Piece" },
  { id: "lorcana", label: "Disney Lorcana" },
  { id: "other", label: "Other collectibles" },
] as const;

export type ServerCategoryId = (typeof SERVER_CATEGORIES)[number]["id"];

const CATEGORY_IDS = new Set<string>(SERVER_CATEGORIES.map((category) => category.id));

export function isServerCategoryId(value: string): value is ServerCategoryId {
  return CATEGORY_IDS.has(value);
}

export function categoryLabel(id: string): string {
  return SERVER_CATEGORIES.find((category) => category.id === id)?.label ?? id;
}

export type GuildBranding = {
  bannerUrl: string | null;
  iconUrl: string | null;
  primaryColor: string | null;
  accentColor: string | null;
  theme: "dark" | "light" | null;
};

export type RoleGating = {
  /** Discord role ids whose members may manage the storefront (owner always can). */
  staffRoleIds: string[];
  /** Role granted as the Seller badge after verification (slice 12 uses it). */
  verifiedSellerRoleId: string | null;
  /** Roles allowed to list, when set — empty means anyone in the server may list. */
  canListRoleIds: string[];
};

export type BillingStatus = "pilot" | "active" | "past_due" | "canceling" | "cancelled";

export type GuildConfig = {
  guildId: string;
  name: string;
  enabled: boolean;
  ownerId: string | null;
  categories: ServerCategoryId[];
  categoriesSource: "declared" | "auto";
  vertical: string;
  branding: GuildBranding;
  roleGating: RoleGating;
  billingStatus: BillingStatus;
  pilotStartedAt: string | null;
  /** True while a cancel-at-period-end is pending (migration 039). */
  cancelAtPeriodEnd: boolean;
  /** When paid access ends for a canceling plan; null when unknown (migration 039). */
  cancelAt: string | null;
  /** End of the current paid period, when Stripe reported one (migration 039). */
  currentPeriodEnd: string | null;
  storefrontEnabled: boolean;
  addedAt: string;
};

export type MonitoredChannel = {
  channelId: string;
  kind: string;
  enabled: boolean;
};

export class NotServerOwnerError extends Error {
  constructor() {
    super("Only the server owner can enlist this server.");
    this.name = "NotServerOwnerError";
  }
}

export class BotNotInGuildError extends Error {
  constructor() {
    super("The Charsi bot is not in that server yet. Install it first, then sign up.");
    this.name = "BotNotInGuildError";
  }
}

export class GuildNotFoundError extends Error {
  constructor() {
    super("That server is not enlisted on Charsi.");
    this.name = "GuildNotFoundError";
  }
}

export class NotManagerError extends Error {
  constructor() {
    super("Only the server owner or a staff role can manage this storefront.");
    this.name = "NotManagerError";
  }
}

/** The bot install link for the sign-up page (slice 25's landing CTA points here, at /servers/join). */
export function botInstallUrl(guildId?: string): string {
  const params = new URLSearchParams({
    client_id: DISCORD_APP_ID,
    scope: "bot applications.commands",
    permissions: String(BOT_INSTALL_PERMISSIONS),
  });
  if (guildId) {
    params.set("guild_id", guildId);
    params.set("disable_guild_select", "true");
  }
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function cleanColor(value: unknown): string | null {
  return typeof value === "string" && HEX_COLOR.test(value.trim()) ? value.trim().toLowerCase() : null;
}

function cleanHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 500) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Pure: branding from untrusted input. Only hex colors and https URLs
 * survive — anything else is dropped, never rendered, so a bad value can
 * never break the storefront page or inject a javascript: URL.
 */
export function sanitizeBranding(input: unknown): GuildBranding {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const theme = raw.theme === "dark" || raw.theme === "light" ? raw.theme : null;
  return {
    bannerUrl: cleanHttpsUrl(raw.bannerUrl ?? raw.banner_url),
    iconUrl: cleanHttpsUrl(raw.iconUrl ?? raw.icon_url),
    primaryColor: cleanColor(raw.primaryColor ?? raw.primary_color),
    accentColor: cleanColor(raw.accentColor ?? raw.accent_color),
    theme,
  };
}

/** Pure: branding merged over existing settings — provided keys replace, absent keys keep. */
export function mergeBranding(existing: GuildBranding, patch: unknown): GuildBranding {
  const clean = sanitizeBranding(patch);
  const patchObj = (typeof patch === "object" && patch !== null ? patch : {}) as Record<string, unknown>;
  const has = (key: string) => key in patchObj || `${key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}` in patchObj;
  return {
    bannerUrl: has("bannerUrl") ? clean.bannerUrl : existing.bannerUrl,
    iconUrl: has("iconUrl") ? clean.iconUrl : existing.iconUrl,
    primaryColor: has("primaryColor") ? clean.primaryColor : existing.primaryColor,
    accentColor: has("accentColor") ? clean.accentColor : existing.accentColor,
    theme: has("theme") ? clean.theme : existing.theme,
  };
}

function sanitizeRoleGating(input: unknown): RoleGating {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const ids = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && isSnowflake(entry)) : [];
  const verified = raw.verifiedSellerRoleId ?? raw.verified_seller_role_id;
  return {
    staffRoleIds: ids(raw.staffRoleIds ?? raw.staff_role_ids),
    verifiedSellerRoleId: typeof verified === "string" && isSnowflake(verified) ? verified : null,
    canListRoleIds: ids(raw.canListRoleIds ?? raw.can_list_role_ids),
  };
}

/** Keyword map for category auto-detection from channel names (spec §26 A1). */
const CATEGORY_KEYWORDS: { id: ServerCategoryId; keywords: string[] }[] = [
  { id: "pokemon", keywords: ["pokemon", "pkmn", "pokémon"] },
  { id: "magic", keywords: ["magic", "mtg"] },
  { id: "yugioh", keywords: ["yugioh", "yu-gi-oh", "ygo"] },
  { id: "sports_cards", keywords: ["sports", "baseball", "basketball", "football", "nba", "nfl", "mlb", "hockey", "nhl"] },
  { id: "one_piece", keywords: ["one piece", "onepiece", "opc"] },
  { id: "lorcana", keywords: ["lorcana"] },
];

/**
 * Pure: detect a server's categories from its channel names. A channel
 * named "sell-graded" says nothing; "pokemon-sell" does. Returns ids in
 * SERVER_CATEGORIES order, deduped. Empty when nothing matches — the
 * caller falls back to the default vertical's category.
 */
export function detectCategoriesFromChannels(channels: { name: string }[]): ServerCategoryId[] {
  const names = channels.map((channel) => channel.name.toLowerCase());
  const found = new Set<ServerCategoryId>();
  for (const { id, keywords } of CATEGORY_KEYWORDS) {
    if (names.some((name) => keywords.some((keyword) => name.includes(keyword)))) found.add(id);
  }
  return SERVER_CATEGORIES.map((category) => category.id).filter((id) => found.has(id));
}

/**
 * Pure: the categories a storefront shows. Declared categories win over
 * auto-detection (spec §26 A1); with neither, the default vertical's
 * category — Pokémon, the platform's first vertical.
 */
export function resolveCategories(config: Pick<GuildConfig, "categories" | "categoriesSource">, detected: ServerCategoryId[] = []): ServerCategoryId[] {
  if (config.categories.length > 0) return config.categories;
  if (detected.length > 0) return detected;
  return ["pokemon"];
}

/** Pure: CSS variables the storefront page applies from branding. Empty when no colors are set. */
export function storefrontStyle(branding: GuildBranding): Record<string, string> {
  const style: Record<string, string> = {};
  if (branding.primaryColor) style["--store-primary"] = branding.primaryColor;
  if (branding.accentColor) style["--store-accent"] = branding.accentColor;
  return style;
}

/** Pure: the letter a storefront tile shows when a server has no icon at all — first letter or digit of the name, else "?". */
export function serverInitial(name: string): string {
  const match = name.match(/[A-Za-z0-9]/);
  return match ? match[0].toUpperCase() : "?";
}

/**
 * The icon a storefront shows (Dan, Dec 25): the server's REAL Discord
 * avatar first — the picture the owner picked for their server in Discord,
 * the one users recognize — then a custom branding icon, and a letter tile
 * only when the server has no avatar at all. Never a generic stock icon.
 *
 * Order: (1) the live Discord guild icon, fetched so a server that changes
 * its avatar picks it up without re-enlisting; (2) branding.iconUrl, but
 * only when it is a real custom icon — a branding URL pointing at this
 * guild's Discord CDN slot is an enlistment-time snapshot, and when the
 * guild read proves the server has no icon that snapshot is stale, so it
 * is skipped (when the read itself fails the snapshot may still be live,
 * so it is kept); (3) null — the caller renders a letter tile from
 * serverInitial(). A slow or failing Discord read falls back after 3s
 * instead of stalling the page.
 */
export async function resolveStorefrontIconUrl(config: Pick<GuildConfig, "guildId"> & { branding: GuildBranding | null }): Promise<string | null> {
  const guild = await Promise.race([
    fetchGuild(config.guildId),
    new Promise<null>((resolve) => {
      const timer = setTimeout(() => resolve(null), 3000);
      timer.unref?.();
    }),
  ]);
  const discordIcon = guildIconUrl(config.guildId, guild?.icon ?? null);
  if (discordIcon) return discordIcon;
  const brandingIcon = config.branding?.iconUrl ?? null;
  if (guild && brandingIcon?.startsWith(`https://cdn.discordapp.com/icons/${config.guildId}/`)) return null;
  return brandingIcon;
}

/** Pure: when the free pilot ends, or null when the server is not on a pilot. */
export function pilotEndsAt(config: Pick<GuildConfig, "billingStatus" | "pilotStartedAt">): Date | null {
  if (config.billingStatus !== "pilot" || !config.pilotStartedAt) return null;
  const started = new Date(config.pilotStartedAt);
  if (Number.isNaN(started.getTime())) return null;
  return new Date(started.getTime() + PILOT_DAYS * 24 * 60 * 60 * 1000);
}

/** Pure: whole days left on the pilot (0 once it has ended), or null when not on a pilot. */
export function pilotDaysRemaining(config: Pick<GuildConfig, "billingStatus" | "pilotStartedAt">, now = new Date()): number | null {
  const ends = pilotEndsAt(config);
  if (!ends) return null;
  return Math.max(0, Math.ceil((ends.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)));
}

/** Pure: one-line billing state for the owner settings page. */
export function billingLabel(config: Pick<GuildConfig, "billingStatus" | "pilotStartedAt" | "cancelAt">, now = new Date()): string {
  if (config.billingStatus === "pilot") {
    const days = pilotDaysRemaining(config, now);
    return days === null ? "Free 30-day pilot" : `Free 30-day pilot — ${days} ${days === 1 ? "day" : "days"} left, then $19/mo + 2% per sale`;
  }
  if (config.billingStatus === "active") return "Active — $19/mo + 2% per sale (seller pays, ~5% total with Stripe)";
  if (config.billingStatus === "canceling") {
    const cancelAt = config.cancelAt ? new Date(config.cancelAt) : null;
    return cancelAt && !Number.isNaN(cancelAt.getTime())
      ? `Cancelling — access until ${cancelAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}, then the storefront goes inactive`
      : "Cancelling at the end of the current paid period, then the storefront goes inactive";
  }
  if (config.billingStatus === "past_due") return "Past due — update billing to keep the storefront live";
  return "Cancelled";
}

/** The test server's grandfathered config: enlisted, storefront live, treated as already paying (spec §17). */
export function testServerDefault(): GuildConfig {
  return {
    guildId: TEST_SERVER_GUILD_ID,
    name: "dan's server 2",
    enabled: true,
    ownerId: null,
    categories: [],
    categoriesSource: "auto",
    vertical: "pokemon_cards",
    branding: { bannerUrl: null, iconUrl: null, primaryColor: null, accentColor: null, theme: null },
    roleGating: { staffRoleIds: [], verifiedSellerRoleId: null, canListRoleIds: [] },
    billingStatus: "active",
    pilotStartedAt: null,
    cancelAtPeriodEnd: false,
    cancelAt: null,
    currentPeriodEnd: null,
    storefrontEnabled: true,
    addedAt: "",
  };
}

type GuildRow = {
  guild_id: string;
  name: string;
  enabled: boolean;
  owner_id: string | null;
  categories: string[] | null;
  categories_source: string | null;
  vertical: string | null;
  branding: unknown;
  role_gating: unknown;
  billing_status: string | null;
  pilot_started_at: Date | string | null;
  cancel_at_period_end?: boolean | null;
  cancel_at?: Date | string | null;
  current_period_end?: Date | string | null;
  storefront_enabled: boolean | null;
  added_at: Date | string;
};

const GUILD_COLS = `guild_id, name, enabled, owner_id, categories, categories_source, vertical,
  branding, role_gating, billing_status,
  to_char(pilot_started_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS pilot_started_at,
  storefront_enabled,
  to_char(added_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS added_at`;

function toGuildConfig(row: GuildRow): GuildConfig {
  const branding = sanitizeBranding(row.branding);
  const roleGating = sanitizeRoleGating(row.role_gating);
  return {
    guildId: row.guild_id,
    name: row.name,
    enabled: row.enabled,
    ownerId: row.owner_id,
    categories: (row.categories ?? []).filter(isServerCategoryId),
    categoriesSource: row.categories_source === "declared" ? "declared" : "auto",
    vertical: row.vertical || "pokemon_cards",
    branding,
    roleGating,
    billingStatus: (["pilot", "active", "past_due", "canceling", "cancelled"].includes(row.billing_status ?? "") ? row.billing_status : "pilot") as BillingStatus,
    pilotStartedAt: row.pilot_started_at instanceof Date ? row.pilot_started_at.toISOString() : (row.pilot_started_at ?? null),
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    cancelAt: row.cancel_at instanceof Date ? row.cancel_at.toISOString() : (row.cancel_at ?? null),
    currentPeriodEnd: row.current_period_end instanceof Date ? row.current_period_end.toISOString() : (row.current_period_end ?? null),
    storefrontEnabled: row.storefront_enabled ?? true,
    addedAt: row.added_at instanceof Date ? row.added_at.toISOString() : String(row.added_at),
  };
}

/** Raw read: null when the row (or the 019 columns) does not exist yet. Throws DatabaseUnavailableError when no DATABASE_URL is set. */
async function getGuildConfigRaw(guildId: string): Promise<GuildConfig | null> {
  try {
    const row = await dbOne<GuildRow>(`SELECT ${GUILD_COLS} FROM discord_servers WHERE guild_id = $1`, [guildId]);
    if (!row) return null;
    // Migration 039 cancel columns: read best-effort in a second
    // query so a pre-039 database still returns the config — folding
    // them into GUILD_COLS would 42703 the whole read.
    try {
      const cancel = await dbOne<{ cancel_at_period_end: boolean | null; cancel_at: Date | string | null; current_period_end: Date | string | null }>(
        `SELECT cancel_at_period_end, cancel_at, current_period_end FROM discord_servers WHERE guild_id = $1`,
        [guildId],
      );
      if (cancel) {
        row.cancel_at_period_end = cancel.cancel_at_period_end;
        row.cancel_at = cancel.cancel_at;
        row.current_period_end = cancel.current_period_end;
      }
    } catch (cancelError) {
      if (!isDbNotSetupError(cancelError)) throw cancelError;
    }
    return toGuildConfig(row);
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * The guild's config, with the test-server grandfathering applied: before
 * migration 019 (or with no database at all) the test server still reads
 * as enlisted and paying, so its storefront exists without re-sign-up.
 * Any other guild reads null until it enlists.
 */
export async function getGuildConfig(guildId: string): Promise<GuildConfig | null> {
  try {
    const config = await getGuildConfigRaw(guildId);
    if (config) return config;
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
    // No database configured: only the grandfathered test server can
    // resolve at all; anything else rethrows so the page can show the
    // database setup notice.
    if (guildId !== TEST_SERVER_GUILD_ID) throw error;
  }
  return guildId === TEST_SERVER_GUILD_ID ? testServerDefault() : null;
}

/** Enlisted servers with a public storefront, for /servers and the marketplace filter. Pre-019, only the grandfathered test server lists. */
export async function listStorefronts(): Promise<GuildConfig[]> {
  try {
    const rows = await dbQuery<GuildRow>(`SELECT ${GUILD_COLS} FROM discord_servers WHERE enabled AND storefront_enabled ORDER BY name`);
    return rows.map(toGuildConfig);
  } catch (error) {
    if (isDbNotSetupError(error)) return [testServerDefault()];
    throw error;
  }
}

/**
 * The servers this user OWNS and has enlisted (slice §35, spec §35) —
 * the account page's "Your server" section. Ownership is the
 * owner_id Discord verified at enlistment, not a name match. Empty
 * before migration 019.
 */
export async function listServersOwnedBy(userId: string): Promise<GuildConfig[]> {
  try {
    const rows = await dbQuery<GuildRow>(`SELECT ${GUILD_COLS} FROM discord_servers WHERE enabled AND owner_id = $1 ORDER BY name`, [userId]);
    return rows.map(toGuildConfig);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Monitored channels for one guild (the slice-7 pull reads the same table). Pre-011, empty. */
export async function listMonitoredChannels(guildId: string): Promise<MonitoredChannel[]> {
  try {
    const rows = await dbQuery<{ channel_id: string; kind: string; enabled: boolean }>(
      `SELECT channel_id, kind, enabled FROM discord_channels WHERE guild_id = $1 ORDER BY channel_id`,
      [guildId],
    );
    return rows.map((row) => ({ channelId: row.channel_id, kind: row.kind, enabled: row.enabled }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Owner always; otherwise a member holding one of the config's staff roles. `memberRoles` null means the member could not be read — owner-only then. */
export function canManageServer(userId: string, config: GuildConfig, memberRoles: string[] | null): boolean {
  if (config.ownerId && config.ownerId === userId) return true;
  if (!memberRoles) return false;
  return config.roleGating.staffRoleIds.some((roleId) => memberRoles.includes(roleId));
}

/** The Charsi platform admin (Dan) — ADMIN_DISCORD_USER_ID in Vercel. Empty env var means no admin is configured, never an open pass. */
export function isCharsiAdmin(userId: string): boolean {
  const admin = process.env.ADMIN_DISCORD_USER_ID?.trim();
  return Boolean(admin) && admin === userId;
}

/**
 * Pure: the row values an enlistment writes, from the caller's input plus
 * what Discord says about the guild. Declared categories win; with none
 * declared, the auto-detected ones are stored (source 'auto'). The guild
 * icon becomes the storefront icon unless branding already sets one.
 */
export function buildEnlistment(input: {
  guildId: string;
  ownerId: string;
  categories?: string[];
  branding?: unknown;
  existing?: GuildConfig | null;
  guildIcon: string | null;
  detectedCategories: ServerCategoryId[];
}): {
  categories: ServerCategoryId[];
  categoriesSource: "declared" | "auto";
  branding: GuildBranding;
  billingStatus: BillingStatus;
  pilotStartedAt: string | null;
} {
  const declared = (input.categories ?? []).filter(isServerCategoryId);
  const categories = declared.length > 0 ? declared : input.detectedCategories;
  const branding = sanitizeBranding(input.branding);
  if (!branding.iconUrl) branding.iconUrl = guildIconUrl(input.guildId, input.guildIcon);
  // A re-sign-up never resets billing: a paying server stays paying, a
  // past-due one stays past-due. A first enlistment starts the free pilot.
  const billingStatus: BillingStatus = input.existing ? input.existing.billingStatus : "pilot";
  const pilotStartedAt =
    input.existing?.pilotStartedAt ?? (billingStatus === "pilot" ? new Date().toISOString() : null);
  return {
    categories,
    categoriesSource: declared.length > 0 ? "declared" : "auto",
    branding,
    billingStatus,
    pilotStartedAt,
  };
}

/**
 * Enlist a server — THE one place a server joins the network (sign-up
 * page → POST /api/servers). Verifies the bot is in the guild and the
 * caller owns it, then upserts the discord_servers row.
 *
 * §25 NOTIFICATION SEAM (slice 22 wires emission in — do not build the
 * notifications table/feed/bell here): enlisting a server is the
 * notifiable event `server.enlisted` (a storefront going live is the
 * same event — enlistment IS the storefront going live). Emit from this
 * function only, once per enlistment, so the feed never double-counts
 * a re-sign-up. The event's audience is the enlisting owner.
 */
export async function enlistServer(input: { guildId: string; ownerId: string; categories?: string[]; branding?: unknown }): Promise<{ config: GuildConfig; created: boolean }> {
  if (!isSnowflake(input.guildId)) throw new Error("That server id does not look like a Discord server id.");
  const guild = await fetchGuild(input.guildId);
  if (!guild) throw new BotNotInGuildError();
  if (!guild.ownerId || guild.ownerId !== input.ownerId) throw new NotServerOwnerError();
  const channels = await fetchGuildChannels(input.guildId);
  const detected = detectCategoriesFromChannels(channels);
  const existing = await getGuildConfigRaw(input.guildId);
  const values = buildEnlistment({ ...input, existing, guildIcon: guild.icon, detectedCategories: detected });
  const row = await dbOne<GuildRow>(
    `INSERT INTO discord_servers
       (guild_id, name, enabled, owner_id, categories, categories_source, vertical, branding, role_gating, billing_status, pilot_started_at, storefront_enabled)
     VALUES ($1, $2, TRUE, $3, $4, $5, 'pokemon_cards', $6, '{}', $7, $8, TRUE)
     ON CONFLICT (guild_id) DO UPDATE
       SET name = EXCLUDED.name,
           enabled = TRUE,
           owner_id = EXCLUDED.owner_id,
           categories = EXCLUDED.categories,
           categories_source = EXCLUDED.categories_source,
           branding = EXCLUDED.branding,
           billing_status = EXCLUDED.billing_status,
           pilot_started_at = EXCLUDED.pilot_started_at,
           storefront_enabled = TRUE
     RETURNING ${GUILD_COLS}`,
    [input.guildId, guild.name, input.ownerId, values.categories, values.categoriesSource, JSON.stringify(values.branding), values.billingStatus, values.pilotStartedAt],
  );
  if (!row) throw new Error("Could not save the server.");
  return { config: toGuildConfig(row), created: !existing };
}

/**
 * Update a storefront's settings — the one place settings change (owner +
 * mods, via POST /api/servers/[guildId]/settings). Branding patches over
 * the stored branding; monitored channels are added (kind 'both') or
 * disabled. No billing change happens here — billing is slice 12.
 */
export async function updateGuildSettings(input: {
  guildId: string;
  userId: string;
  memberRoles: string[] | null;
  branding?: unknown;
  addChannels?: string[];
  removeChannels?: string[];
}): Promise<GuildConfig> {
  const existing = await getGuildConfigRaw(input.guildId);
  if (!existing) throw new GuildNotFoundError();
  if (!canManageServer(input.userId, existing, input.memberRoles)) throw new NotManagerError();
  const branding = input.branding !== undefined ? mergeBranding(existing.branding, input.branding) : existing.branding;
  const row = await dbOne<GuildRow>(
    `UPDATE discord_servers SET branding = $2 WHERE guild_id = $1 RETURNING ${GUILD_COLS}`,
    [input.guildId, JSON.stringify(branding)],
  );
  if (!row) throw new GuildNotFoundError();
  const added = (input.addChannels ?? []).filter(isSnowflake);
  for (const channelId of added) {
    try {
      await dbQuery(
        `INSERT INTO discord_channels (guild_id, channel_id, kind, enabled) VALUES ($1, $2, 'both', TRUE)
         ON CONFLICT (channel_id) DO UPDATE SET enabled = TRUE, guild_id = EXCLUDED.guild_id`,
        [input.guildId, channelId],
      );
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
    }
  }
  const removed = (input.removeChannels ?? []).filter(isSnowflake);
  for (const channelId of removed) {
    try {
      await dbQuery(`UPDATE discord_channels SET enabled = FALSE WHERE guild_id = $1 AND channel_id = $2`, [input.guildId, channelId]);
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
    }
  }
  return toGuildConfig(row);
}

/**
 * Remove / unsubscribe a server (§38.2 + §35 — every server row needs an
 * obvious remove action). Owner-only: the server stops being scraped and
 * its storefront goes dark, and billing is cancelled so the $19/mo never
 * bills again. The row itself is kept (reversible — re-enlisting restores
 * it), as are its channels and listings. Returns false when the database
 * is not set up; throws GuildNotFoundError / NotManagerError otherwise.
 */
export async function unenlistServer(guildId: string, userId: string, memberRoles: string[] | null): Promise<boolean> {
  const existing = await getGuildConfigRaw(guildId);
  if (!existing) throw new GuildNotFoundError();
  if (!canManageServer(userId, existing, memberRoles)) throw new NotManagerError();
  try {
    await dbQuery(
      `UPDATE discord_servers SET enabled = FALSE, storefront_enabled = FALSE, billing_status = 'cancelled' WHERE guild_id = $1`,
      [guildId],
    );
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}
