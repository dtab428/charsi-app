/**
 * Discord guild reads over the REST API (slice 11 — server sign-up and
 * owner/mod checks). Plain fetch, bot-token auth, no SDK, no gateway —
 * the same pattern as src/lib/discord-scrape.ts. Nothing here writes to
 * Discord; it only reads guild info the bot can already see.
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
