import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { isReferrerCode, referrerFromCookieHeader } from "@/lib/referrals";
import { appOrigin, cookieOptions, discordConfigured, OAUTH_COOKIE, seal } from "@/lib/session";
import { isSafeNextPath } from "@/lib/seller-loop";

export async function GET(request: Request) {
  const origin = appOrigin(request);
  if (!discordConfigured()) return NextResponse.redirect(`${origin}/?signin=unconfigured`);
  const state = crypto.randomBytes(16).toString("hex");
  // Slice 17: the zero-friction loop's deep link — where the seller
  // lands after signing in (the pending transaction). Only a
  // same-origin relative path is ever sealed; anything else is
  // dropped here and the callback falls back to /?signin=ok.
  const url = new URL(request.url);
  const next = url.searchParams.get("next");
  // Slice 15 (redesigned, spec §16.3): attribution at sign-up. The
  // referrer code rides through the OAuth flow inside the sealed
  // state payload, so the callback can record it on the new account
  // at creation. It comes from the /r/<sellerId> cookie first; a
  // ?ref= on the sign-in link itself is the fallback (a shared
  // listing link carries it that way). A code that is not a Discord
  // user id is dropped here, never sealed.
  const refCandidate = referrerFromCookieHeader(request.headers.get("cookie")) ?? url.searchParams.get("ref");
  const ref = isReferrerCode(refCandidate) ? refCandidate.trim() : undefined;
  const sealed = seal(isSafeNextPath(next) ? { state, next, ...(ref ? { ref } : {}) } : { state, ...(ref ? { ref } : {}) }, 600);
  if (!sealed) return NextResponse.redirect(`${origin}/?signin=unconfigured`);
  const authorize = new URL("https://discord.com/oauth2/authorize");
  authorize.searchParams.set("client_id", process.env.DISCORD_CLIENT_ID ?? "");
  authorize.searchParams.set("response_type", "code");
  // Slice 17: `guilds` joins `identify` so the callback can record
  // which enlisted servers the user shares with Charsi (§26 B4) —
  // the multi-server sign-in view. The consent screen now also asks
  // to know the user's servers; nothing else is requested.
  authorize.searchParams.set("scope", "identify guilds");
  authorize.searchParams.set("redirect_uri", `${origin}/api/auth/discord/callback`);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("prompt", "consent");
  const response = NextResponse.redirect(authorize);
  response.cookies.set(OAUTH_COOKIE, sealed, cookieOptions(600));
  return response;
}
