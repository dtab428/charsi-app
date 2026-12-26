/**
 * Discord guild reads over the REST API (slice 11 — server sign-up and
 * owner/mod checks). Plain fetch, bot-token auth, no SDK, no gateway —
 * the same pattern as src/lib/discord-scrape.ts. It only reads guild
 * info the bot can already see — except one write: leaveGuild, the
 * bot leaving a guild on unsubscribe (Dec 25, My servers flow), so a
 * removed server is verifiably gone from the member list.
 *
 * Every function returns a "not configured / not found" result instead of
 * throwing when the bot token is unset or the guild is unreachable, so
 * callers can turn that into a plain user-facing message. Tests mock
 * global fetch; no bot token is ever needed.
 */

export type DiscordGuildInfo = {
  id: string;
  name: string;
  /** Guild icon hash, or null when the server has no icon. */
  icon: string | null;
  /** Discord user id of the server owner. */
  ownerId: string | null;
};

export type DiscordGuildChannel = {
  id: string;
  name: string;
  /** Discord channel type: 0 text, 15 forum, 5 announcement, ... */
  type: number;
};

export type DiscordGuildMember = {
  userId: string;
  roles: string[];
};

const DISCORD_API = "https://discord.com/api/v10";

export function discordGuildConfigured(): boolean {
  return Boolean(process.env.DISCORD_BOT_TOKEN?.trim());
}

function botHeaders(): Record<string, string> {
  return { authorization: `Bot ${process.env.DISCORD_BOT_TOKEN ?? ""}` };
}

async function getJson(path: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  if (!discordGuildConfigured()) return { ok: false, status: 0, body: null };
  try {
    const response = await fetch(`${DISCORD_API}${path}`, {
      headers: botHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false, status: response.status, body: null };
    return { ok: true, status: response.status, body: await response.json() };
  } catch {
    return { ok: false, status: 0, body: null };
  }
}

/** The guild the bot is in, or null when the bot is not in it / unreachable. `owner_id` is how sign-up proves the caller owns the server. */
export async function fetchGuild(guildId: string): Promise<DiscordGuildInfo | null> {
  const result = await getJson(`/guilds/${guildId}`);
  if (!result.ok) return null;
  const body = result.body as { id?: unknown; name?: unknown; icon?: unknown; owner_id?: unknown };
  if (typeof body.id !== "string" || typeof body.name !== "string") return null;
  return {
    id: body.id,
    name: body.name,
    icon: typeof body.icon === "string" ? body.icon : null,
    ownerId: typeof body.owner_id === "string" ? body.owner_id : null,
  };
}

/**
 * Is the bot still in this guild? (My servers flow, Dan Dec 25.)
 * Only a 404 means "not in" — the bot was kicked or the server was
 * deleted. Anything else (401 stale token, 403, 5xx, network) is
 * "unknown" and must NEVER mark a server bot-removed: a stale token
 * is not a kicked bot, and marking every server on a token failure
 * would be the silent-visibility-loss bug in reverse.
 */
export type GuildPresence = "in" | "not-in" | "unknown";

export async function fetchGuildPresence(guildId: string): Promise<GuildPresence> {
  const result = await getJson(`/guilds/${guildId}`);
  if (result.ok) return "in";
  if (result.status === 404) return "not-in";
  return "unknown";
}

/**
 * Make the bot LEAVE a guild (Dec 25, My servers flow): unsubscribing
 * a server removes Charsi from it completely, and the acceptance test
 * is that the bot is verifiably gone from the member list — a leave
 * that only looks like it worked is not a leave. DELETE
 * /users/@me/guilds/{id} returns 204 on success. Best-effort, never
 * throws: false when the token is unset, stale (401), or Discord
 * does not answer — the caller reports that plainly instead of
 * claiming the bot left.
 */
export async function leaveGuild(guildId: string): Promise<boolean> {
  if (!discordGuildConfigured()) return false;
  try {
    const response = await fetch(`${DISCORD_API}/users/@me/guilds/${guildId}`, {
      method: "DELETE",
      headers: botHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Channel names, for category auto-detection at sign-up (spec §26 A1). Text, forum, and announcement channels only — voice/stage/categories carry no listing signal. */
export async function fetchGuildChannels(guildId: string): Promise<DiscordGuildChannel[]> {
  const result = await getJson(`/guilds/${guildId}/channels`);
  if (!result.ok || !Array.isArray(result.body)) return [];
  return (result.body as { id?: unknown; name?: unknown; type?: unknown }[])
    .filter((channel) => typeof channel.id === "string" && typeof channel.name === "string" && (channel.type === 0 || channel.type === 5 || channel.type === 15))
    .map((channel) => ({ id: channel.id as string, name: channel.name as string, type: channel.type as number }));
}

/** One member's role ids, for the owner/mod manage check. Null when the member is not in the guild or the fetch fails. */
export async function fetchGuildMember(guildId: string, userId: string): Promise<DiscordGuildMember | null> {
  const result = await getJson(`/guilds/${guildId}/members/${userId}`);
  if (!result.ok) return null;
  const body = result.body as { user?: { id?: unknown }; roles?: unknown };
  if (!Array.isArray(body.roles) || typeof body.user?.id !== "string") return null;
  return { userId: body.user.id, roles: body.roles.filter((role): role is string => typeof role === "string") };
}

/** Public CDN URL for a guild icon hash, or null. Used as the storefront icon fallback when no branding icon was set. */
export function guildIconUrl(guildId: string, iconHash: string | null): string | null {
  if (!iconHash) return null;
  const ext = iconHash.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/icons/${guildId}/${iconHash}.${ext}?size=128`;
}
