import { NextResponse } from "next/server";
import { referrerForSignup } from "@/lib/referrals";
import { appOrigin, discordConfigured, OAUTH_COOKIE, sessionCookie, unseal } from "@/lib/session";
import { landingPath, recordSignIn } from "@/lib/seller-loop";

type DiscordUser = { id?: string; username?: string; global_name?: string | null; avatar?: string | null };
type DiscordGuild = { id?: unknown };

export async function GET(request: Request) {
  const origin = appOrigin(request);
  const fail = (reason: string) => {
    const response = NextResponse.redirect(`${origin}/?signin=${reason}`);
    response.cookies.delete(OAUTH_COOKIE);
    return response;
  };
  if (!discordConfigured()) return fail("unconfigured");

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieHeader = request.headers.get("cookie") ?? "";
  const stored = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${OAUTH_COOKIE}=`))
    ?.slice(OAUTH_COOKIE.length + 1);
  const expected = unseal<{ state: string; next?: unknown; ref?: unknown }>(stored);
  if (!code || !state || !expected || expected.state !== state) return fail("failed");

  try {
    const token = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID ?? "",
        client_secret: process.env.DISCORD_CLIENT_SECRET ?? "",
        grant_type: "authorization_code",
        code,
        redirect_uri: `${origin}/api/auth/discord/callback`,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!token.ok) return fail("failed");
    const { access_token } = (await token.json()) as { access_token?: string };
    if (!access_token) return fail("failed");
    const me = await fetch("https://discord.com/api/users/@me", {
      headers: { authorization: `Bearer ${access_token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!me.ok) return fail("failed");
    const user = (await me.json()) as DiscordUser;
    if (!user.id || !/^[0-9]{5,25}$/.test(user.id)) return fail("failed");
    // Slice 17: record the sign-in (the claim — this user's drafts
    // are already under their Discord id) and the enlisted servers
    // they share with Charsi (§26 B4), from the `guilds` scope.
    // Best-effort: a failed guild fetch or DB write never fails the
    // sign-in itself.
    //
    // Slice §35: the raw guild list is also snapshotted (name, icon,
    // owner, permissions) so the /servers/join picker can list the
    // servers the user owns or manages — the access token is never
    // stored, so sign-in is the only moment the list is visible.
    let guildIds: string[] = [];
    let guildSnapshot: unknown = [];
    try {
      const guilds = await fetch("https://discord.com/api/users/@me/guilds", {
        headers: { authorization: `Bearer ${access_token}` },
        signal: AbortSignal.timeout(8000),
      });
      if (guilds.ok) {
        const list = (await guilds.json()) as DiscordGuild[];
        if (Array.isArray(list)) {
          guildSnapshot = list;
          guildIds = list.map((guild) => (typeof guild.id === "string" ? guild.id : "")).filter(Boolean);
        }
      }
    } catch {
      // No server list this sign-in; the identity record still lands.
    }
    const sessionUser = {
      id: user.id,
      name: user.global_name || user.username || "Discord user",
      avatar: user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64` : null,
      // The raw Discord handle (dtab428) — stored on the users row so
      // listings and seller profiles can show it next to the display
      // name. The name above is the display name, not the handle.
      username: user.username ?? null,
      provider: "discord" as const,
    };
    // Slice 15 (redesigned, spec §16.3): attribution at sign-up.
    // The referrer rode through the OAuth flow in the sealed state
    // payload; it is recorded on the account at creation — first
    // referrer wins, a returning user is never re-attributed, and
    // referring yourself is not attribution. Best-effort, like the
    // rest of recordSignIn: a missed write never fails the sign-in.
    const referrerId = referrerForSignup(typeof expected.ref === "string" ? expected.ref : null, user.id);
    await recordSignIn(sessionUser, guildIds, guildSnapshot, referrerId);
    const cookie = sessionCookie(sessionUser);
    if (!cookie) return fail("unconfigured");
    // Slice 17: land directly on the pending transaction when the
    // sign-in came from a seller-interest DM — the deep link is the
    // whole point. landingPath only ever returns a validated
    // same-origin path, or home with the sign-in flag.
    const response = NextResponse.redirect(`${origin}${landingPath(expected.next)}`);
    response.cookies.set(cookie.name, cookie.value, cookie.options);
    response.cookies.delete(OAUTH_COOKIE);
    return response;
  } catch {
    return fail("failed");
  }
}
