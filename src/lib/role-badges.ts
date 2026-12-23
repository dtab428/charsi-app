import { DatabaseUnavailableError, dbOne, dbQuery, isDbNotSetupError } from "./db";
import { getGuildMemberRoles } from "./discord";
import { isSnowflake } from "./discord-scrape";

/**
 * Discord server seller-role badges (spec §30 Half 3, confirmed by Dan
 * Dec 22 ~11:57pm). A role badge is a REAL Discord property: a server
 * sets seller roles (gold / silver / bronze) on its members in Discord
 * itself; Charsi reads that property from the Discord API (member
 * roles) and shows it. A role badge is earned standing imported from
 * the server — never sold, never a Charsi invention — and it is always
 * labeled by the source server, like imported reputation (§30).
 *
 * This is a separate badge source from the slice-12 Charsi-side Seller
 * badge (seller-badge.ts: account age + attestation, one row per user
 * in `seller_badges`, migration 020). The two must not be confused in
 * the UI: the slice-12 badge reads "✓ Seller badge", a role badge
 * reads "◆ Gold seller · <server>". The slice-12 grant/revoke funnels
 * are untouched here.
 *
 * Mapping, per server (migration 029):
 *   1. Explicit rows in `server_role_badges` (role id → tier), set by
 *      a server owner/mod through POST /api/servers/[guildId]/role-badges.
 *      Matching is by role id, so a role rename never breaks it. This
 *      is the configurable mapping — role names differ by server, so
 *      no server's names are hardcoded.
 *   2. Name fallback when no explicit row matches: a role whose name
 *      contains a tier word (gold / silver / bronze) AND a seller word
 *      (seller / trader) maps to that tier. A role named "Gold Seller"
 *      in any server just works, with no config step.
 * One badge per user per server — the highest tier wins when a member
 * holds several matching roles. `user_role_badges` is the resolved
 * snapshot; the sync below refreshes it from Discord.
 *
 * Reads degrade to "no badges" until migration 029 is applied (the
 * same isDbNotSetupError pattern as seller-badge.ts) and when no
 * DATABASE_URL is set the callers show the setup notice, never an
 * error page. The sync never throws: a Discord or DB failure leaves
 * the last snapshot in place and returns it.
 */

/** The three tiers, highest first. */
export const ROLE_BADGE_TIERS = ["gold", "silver", "bronze"] as const;
export type RoleBadgeTier = (typeof ROLE_BADGE_TIERS)[number];

const TIER_RANK: Record<RoleBadgeTier, number> = { gold: 3, silver: 2, bronze: 1 };

/** A snapshot is re-read from Discord when its last check is older than this. */
export const ROLE_BADGE_STALE_MS = 60 * 60 * 1000;

export type DiscordRole = { id: string; name: string };

export type RoleBadgeMapping = {
  guildId: string;
  roleId: string;
  roleName: string;
  tier: RoleBadgeTier;
};

/** One resolved role badge: a user, a server, a tier. serverName labels the source. */
export type RoleBadge = {
  userId: string;
  guildId: string;
  serverName: string;
  tier: RoleBadgeTier;
  roleId: string;
  roleName: string;
  checkedAt: Date;
};

export function isRoleBadgeTier(value: unknown): value is RoleBadgeTier {
  return value === "gold" || value === "silver" || value === "bronze";
}

/** Pure: "Gold" / "Silver" / "Bronze" — the tier word as a display word. */
export function tierLabel(tier: RoleBadgeTier): string {
  return tier === "gold" ? "Gold" : tier === "silver" ? "Silver" : "Bronze";
}

const TIER_WORDS: { word: string; tier: RoleBadgeTier }[] = [
  { word: "gold", tier: "gold" },
  { word: "silver", tier: "silver" },
  { word: "bronze", tier: "bronze" },
];

/**
 * Pure: the tier a role name implies on its own — a tier word (gold /
 * silver / bronze) AND a seller word (seller / trader). Both are
 * required: a role called just "Gold" (a Nitro perk, a color) is not a
 * seller tier, and a role called just "Seller" has no tier. The first
 * tier word in gold → silver → bronze order wins when a name carries
 * two ("Gold Silver Sellers" is gold — the explicit mapping is the
 * escape hatch for a name that genuinely means something else).
 */
export function tierFromRoleName(roleName: string): RoleBadgeTier | null {
  const name = roleName.toLowerCase();
  const sellerWord = name.includes("seller") || name.includes("trader");
  if (!sellerWord) return null;
  for (const { word, tier } of TIER_WORDS) {
    if (name.includes(word)) return tier;
  }
  return null;
}

/**
 * Pure: the tier one role maps to — an explicit per-server mapping by
 * role id wins; otherwise the name fallback. Null when the role is not
 * a seller tier in this server.
 */
export function resolveRoleBadgeTier(role: DiscordRole, mappings: RoleBadgeMapping[]): RoleBadgeTier | null {
  const explicit = mappings.find((mapping) => mapping.roleId === role.id);
  if (explicit) return explicit.tier;
  return tierFromRoleName(role.name);
}

/**
 * Pure: the single badge a member's roles earn in one server — the
 * highest tier wins; on a tie the first role in the member's list
 * wins, so the result is stable for a given role order. Null when no
 * role maps to a tier.
 */
export function bestRoleBadge(roles: DiscordRole[], mappings: RoleBadgeMapping[]): { tier: RoleBadgeTier; roleId: string; roleName: string } | null {
  let best: { tier: RoleBadgeTier; roleId: string; roleName: string } | null = null;
  for (const role of roles) {
    const tier = resolveRoleBadgeTier(role, mappings);
    if (!tier) continue;
    if (!best || TIER_RANK[tier] > TIER_RANK[best.tier]) best = { tier, roleId: role.id, roleName: role.name };
  }
  return best;
}

/** Pure: the chip label — tier + source server, so the badge is never shown without saying where it came from. */
export function roleBadgeLabel(badge: Pick<RoleBadge, "tier" | "serverName">): string {
  const server = badge.serverName || "Discord server";
  return `◆ ${tierLabel(badge.tier)} seller · ${server}`;
}

/** Pure: the full line — label plus the role it came from, for the chip tooltip and the account page. */
export function roleBadgeLine(badge: Pick<RoleBadge, "tier" | "serverName" | "roleName">): string {
  return `${roleBadgeLabel(badge)} — Discord role "${badge.roleName}". Earned standing from that server, never sold.`;
}

/** Pure: the { label, line } pair a listing component takes, so the client component never imports this server-only module. */
export function roleBadgeDisplay(badge: RoleBadge): { label: string; line: string } {
  return { label: roleBadgeLabel(badge), line: roleBadgeLine(badge) };
}

type RoleBadgeRow = {
  user_id: string;
  guild_id: string;
  tier: string;
  role_id: string;
  role_name: string;
  server_name: string;
  checked_at: Date;
};

function badgeRow(row: RoleBadgeRow): RoleBadge {
  return {
    userId: row.user_id,
    guildId: row.guild_id,
    serverName: row.server_name,
    tier: (isRoleBadgeTier(row.tier) ? row.tier : "bronze") as RoleBadgeTier,
    roleId: row.role_id,
    roleName: row.role_name,
    checkedAt: row.checked_at,
  };
}

const BADGE_COLS = `user_id, guild_id, tier, role_id, role_name, server_name, checked_at`;

/** Explicit mappings for one server. [] when migration 029 is not applied yet — never an error. */
export async function listRoleBadgeMappings(guildId: string): Promise<RoleBadgeMapping[]> {
  try {
    const rows = await dbQuery<{ guild_id: string; role_id: string; role_name: string; tier: string }>(
      `SELECT guild_id, role_id, role_name, tier FROM server_role_badges WHERE guild_id = $1 ORDER BY role_name`,
      [guildId],
    );
    return rows
      .filter((row) => isRoleBadgeTier(row.tier))
      .map((row) => ({ guildId: row.guild_id, roleId: row.role_id, roleName: row.role_name, tier: row.tier as RoleBadgeTier }));
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Set one explicit mapping (upsert by guild + role id). The role name is
 * stored for display; matching is by id. Throws on a bad guild/role id
 * or tier — the route turns that into a 400, never a row.
 */
export async function setRoleBadgeMapping(input: { guildId: string; roleId: string; roleName: string; tier: RoleBadgeTier }): Promise<RoleBadgeMapping> {
  if (!isSnowflake(input.guildId) || !isSnowflake(input.roleId)) throw new Error("That server or role id does not look like a Discord id.");
  if (!isRoleBadgeTier(input.tier)) throw new Error("Tier must be gold, silver, or bronze.");
  const roleName = input.roleName.trim().slice(0, 100);
  if (!roleName) throw new Error("A role name is required.");
  const row = await dbOne<{ guild_id: string; role_id: string; role_name: string; tier: string }>(
    `INSERT INTO server_role_badges (guild_id, role_id, role_name, tier)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (guild_id, role_id) DO UPDATE SET role_name = EXCLUDED.role_name, tier = EXCLUDED.tier
     RETURNING guild_id, role_id, role_name, tier`,
    [input.guildId, input.roleId, roleName, input.tier],
  );
  if (!row) throw new Error("Could not save the role mapping.");
  return { guildId: row.guild_id, roleId: row.role_id, roleName: row.role_name, tier: row.tier as RoleBadgeTier };
}

/** Remove one explicit mapping. False when there was none (or 029 is not applied yet). */
export async function removeRoleBadgeMapping(guildId: string, roleId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ role_id: string }>(`DELETE FROM server_role_badges WHERE guild_id = $1 AND role_id = $2 RETURNING role_id`, [guildId, roleId]);
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** One user's resolved role badges, across servers. [] when 029 is not applied yet — never an error. */
export async function getUserRoleBadges(userId: string): Promise<RoleBadge[]> {
  try {
    const rows = await dbQuery<RoleBadgeRow>(`SELECT ${BADGE_COLS} FROM user_role_badges WHERE user_id = $1 ORDER BY server_name`, [userId]);
    return rows.map(badgeRow);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Resolved role badges for a batch of users, keyed by user id — one read for a run, the same pattern as getSellerBadges. */
export async function getRoleBadgesForSellers(userIds: string[]): Promise<Map<string, RoleBadge[]>> {
  const found = new Map<string, RoleBadge[]>();
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return found;
  try {
    const rows = await dbQuery<RoleBadgeRow>(`SELECT ${BADGE_COLS} FROM user_role_badges WHERE user_id = ANY($1) ORDER BY server_name`, [ids]);
    for (const row of rows) {
      const badge = badgeRow(row);
      const list = found.get(badge.userId) ?? [];
      list.push(badge);
      found.set(badge.userId, list);
    }
    return found;
  } catch (error) {
    if (isDbNotSetupError(error)) return found;
    throw error;
  }
}

type EnlistedGuild = { guild_id: string; name: string };

/** Servers Charsi knows (discord_servers, migration 011). [] before 011/029 — the sync then has nothing to check. */
async function listEnlistedGuilds(): Promise<EnlistedGuild[]> {
  try {
    return await dbQuery<EnlistedGuild>(`SELECT guild_id, name FROM discord_servers WHERE enabled ORDER BY name`);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/**
 * Sync one user's badge in one guild: read their member roles from
 * Discord (the same bot-token REST read the reputation score uses),
 * resolve the tier, and write the snapshot + the check row. A member
 * with no matching role loses the badge row for that guild — roles
 * are read live, so a removed role stops showing. Throws only when
 * the DB write itself fails; a Discord failure (or an unset bot
 * token) resolves to null and leaves the snapshot untouched.
 */
async function syncRoleBadgesForUserInGuild(
  userId: string,
  guild: EnlistedGuild,
): Promise<RoleBadge | null> {
  const mappings = await listRoleBadgeMappings(guild.guild_id);
  const roles = await getGuildMemberRoles(guild.guild_id, userId);
  // Null means the read failed (bot token unset, bot not in the guild,
  // member not in the guild, Discord down) — that is not evidence of
  // no badge, so the snapshot and the check row are left alone and a
  // transient failure never wipes a badge or burns the throttle. An
  // empty list means the member was read and holds no roles.
  if (roles === null) return null;
  const best = bestRoleBadge(roles, mappings);
  const now = new Date();
  if (!best) {
    await dbQuery(`DELETE FROM user_role_badges WHERE user_id = $1 AND guild_id = $2`, [userId, guild.guild_id]);
  } else {
    await dbQuery(
      `INSERT INTO user_role_badges (user_id, guild_id, tier, role_id, role_name, server_name, checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, guild_id) DO UPDATE
         SET tier = EXCLUDED.tier, role_id = EXCLUDED.role_id, role_name = EXCLUDED.role_name,
             server_name = EXCLUDED.server_name, checked_at = EXCLUDED.checked_at`,
      [userId, guild.guild_id, best.tier, best.roleId, best.roleName, guild.name, now],
    );
  }
  await dbQuery(
    `INSERT INTO user_role_badge_checks (user_id, guild_id, checked_at) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, guild_id) DO UPDATE SET checked_at = EXCLUDED.checked_at`,
    [userId, guild.guild_id, now],
  );
  return best
    ? { userId, guildId: guild.guild_id, serverName: guild.name, tier: best.tier, roleId: best.roleId, roleName: best.roleName, checkedAt: now }
    : null;
}

/**
 * Sync one user's role badges across every enlisted server. Never
 * throws — a Discord or DB failure returns the last snapshot as-is,
 * so a listing page can call this best-effort and still render.
 * Returns the fresh snapshot (what getUserRoleBadges would read).
 */
export async function syncRoleBadgesForUser(userId: string): Promise<RoleBadge[]> {
  try {
    const guilds = await listEnlistedGuilds();
    for (const guild of guilds) {
      try {
        await syncRoleBadgesForUserInGuild(userId, guild);
      } catch {
        // One bad guild never fails the whole sync — same rule as the
        // favorites cron's per-user rule and the slice-7 pull's
        // per-channel rule.
      }
    }
    return await getUserRoleBadges(userId);
  } catch {
    try {
      return await getUserRoleBadges(userId);
    } catch {
      return [];
    }
  }
}

/**
 * Refresh a user's badges only where the last check is stale (older
 * than ROLE_BADGE_STALE_MS) or never happened — the throttle that
 * keeps a listing view from calling Discord on every load. A guild
 * whose member read comes back empty (bot not in it, member not in
 * it) is left alone, so the throttle does not burn on guilds that
 * cannot answer. Never throws; returns the snapshot as it stands.
 */
export async function refreshRoleBadgesIfStale(userId: string, now: Date = new Date()): Promise<RoleBadge[]> {
  try {
    const guilds = await listEnlistedGuilds();
    if (guilds.length === 0) return await getUserRoleBadges(userId);
    let checks: { guild_id: string; checked_at: Date }[] = [];
    try {
      checks = await dbQuery<{ guild_id: string; checked_at: Date }>(
        `SELECT guild_id, checked_at FROM user_role_badge_checks WHERE user_id = $1`,
        [userId],
      );
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
      return [];
    }
    const lastChecked = new Map(checks.map((check) => [check.guild_id, new Date(check.checked_at).getTime()]));
    for (const guild of guilds) {
      const last = lastChecked.get(guild.guild_id);
      if (last !== undefined && now.getTime() - last < ROLE_BADGE_STALE_MS) continue;
      try {
        await syncRoleBadgesForUserInGuild(userId, guild);
      } catch {
        // One bad guild never fails the refresh.
      }
    }
    return await getUserRoleBadges(userId);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) return [];
    try {
      return await getUserRoleBadges(userId);
    } catch {
      return [];
    }
  }
}
