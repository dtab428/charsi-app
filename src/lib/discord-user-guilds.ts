import { dbQuery, dbTx, isDbNotSetupError } from "./db";
import { guildIconUrl } from "./discord-guild";

/**
 * The signed-in user's Discord servers (slice §35, spec §35 step 2).
 *
 * The picker cannot call Discord's /users/@me/guilds itself: the user
 * access token lives only for the OAuth callback — it is never stored
 * — so the callback snapshots the guild list into `user_discord_guilds`
 * (migration 027) at every sign-in, and the picker reads the snapshot.
 * A user who last signed in before 027 sees an empty snapshot and is
 * asked to sign in again, which refreshes it.
 *
 * Ownership clarity is the hard requirement (Dan, Dec 22 ~10:43pm):
 * every listed server says plainly whether the user OWNS it or just
 * manages it, on the picker and on the account page.
 */

/** MANAGE_GUILD — the Discord permission bit for managing a server (0x20). */
export const MANAGE_GUILD_PERMISSION = BigInt(0x20);

export type UserGuild = {
  id: string;
  name: string;
  /** Guild icon hash, or null when the server has no icon. */
  icon: string | null;
  /** Discord's `owner` flag on the guild object. */
  owner: boolean;
  /** The user's permission bitfield in the guild, as a bigint. */
  permissions: bigint;
};

/**
 * Pure: a raw Discord /users/@me/guilds payload (or anything else)
 * into clean UserGuild rows. Only well-formed rows survive — a bad
 * entry is dropped, never rendered, so a malformed snapshot can never
 * break the picker or leak a server the user does not manage.
 */
export function parseUserGuilds(input: unknown): UserGuild[] {
  if (!Array.isArray(input)) return [];
  const rows: UserGuild[] = [];
  for (const entry of input) {
    if (typeof entry !== "object" || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.id !== "string" || !/^[0-9]{5,25}$/.test(raw.id)) continue;
    let permissions = BigInt(0);
    if (typeof raw.permissions === "string" && /^[0-9]+$/.test(raw.permissions)) {
      try {
        permissions = BigInt(raw.permissions);
      } catch {
        permissions = BigInt(0);
      }
    } else if (typeof raw.permissions === "number" && Number.isSafeInteger(raw.permissions) && raw.permissions >= 0) {
      permissions = BigInt(raw.permissions);
    }
    rows.push({
      id: raw.id,
      name: typeof raw.name === "string" ? raw.name.slice(0, 100) : "",
      icon: typeof raw.icon === "string" ? raw.icon : null,
      owner: raw.owner === true,
      permissions,
    });
  }
  return rows;
}

/** Pure: the user owns the server, or holds Manage Server in it. */
export function canManageGuild(guild: Pick<UserGuild, "owner" | "permissions">): boolean {
  return guild.owner || (guild.permissions & MANAGE_GUILD_PERMISSION) !== BigInt(0);
}

/** Pure: only the guilds the user owns or manages — the picker list. */
export function manageableGuilds(guilds: UserGuild[]): UserGuild[] {
  return guilds.filter(canManageGuild);
}

/** Pure: the ownership label the picker and the account page show. */
export function guildRoleLabel(guild: Pick<UserGuild, "owner">): "Owner" | "Manager" {
  return guild.owner ? "Owner" : "Manager";
}

/** Public CDN URL for a snapshot guild's icon, or null. */
export function userGuildIconUrl(guild: Pick<UserGuild, "id" | "icon">): string | null {
  return guildIconUrl(guild.id, guild.icon);
}

type UserGuildRow = {
  guild_id: string;
  name: string;
  icon: string | null;
  is_owner: boolean;
  permissions: string | number;
};

function toUserGuild(row: UserGuildRow): UserGuild {
  let permissions = BigInt(0);
  try {
    permissions = BigInt(row.permissions);
  } catch {
    permissions = BigInt(0);
  }
  return { id: row.guild_id, name: row.name, icon: row.icon, owner: row.is_owner, permissions };
}

/**
 * Snapshot a sign-in's guild list: replace the user's rows with the
 * fresh list. Best-effort — a missing table (pre-027) or a DB problem
 * only means the picker reads empty until the next sign-in; the
 * sign-in itself never fails over it. Returns false when nothing was
 * stored.
 */
export async function saveUserGuilds(userId: string, guilds: UserGuild[]): Promise<boolean> {
  try {
    await dbTx(async (query) => {
      await query(`DELETE FROM user_discord_guilds WHERE user_id = $1`, [userId]);
      for (const guild of guilds) {
        await query(
          `INSERT INTO user_discord_guilds (user_id, guild_id, name, icon, is_owner, permissions)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (user_id, guild_id) DO UPDATE
             SET name = EXCLUDED.name, icon = EXCLUDED.icon, is_owner = EXCLUDED.is_owner,
                 permissions = EXCLUDED.permissions, updated_at = now()`,
          [userId, guild.id, guild.name, guild.icon, guild.owner, guild.permissions.toString()],
        );
      }
    });
    return true;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** The user's snapshot guilds, freshest sign-in first by name. Empty before migration 027. */
export async function listUserGuilds(userId: string): Promise<UserGuild[]> {
  try {
    const rows = await dbQuery<UserGuildRow>(
      `SELECT guild_id, name, icon, is_owner, permissions FROM user_discord_guilds WHERE user_id = $1 ORDER BY name`,
      [userId],
    );
    return rows.map(toUserGuild);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** The snapshot guilds the user owns or manages — the picker list. */
export async function listManageableGuilds(userId: string): Promise<UserGuild[]> {
  return manageableGuilds(await listUserGuilds(userId));
}
