import { NextResponse } from "next/server";
import { dbConfigured } from "@/lib/db";
import { roleBadgeDisplay, syncRoleBadgesForUser } from "@/lib/role-badges";
import { currentUser } from "@/lib/session";

/**
 * POST /api/role-badges/refresh — re-read the caller's Discord roles
 * from the bot and refresh their role badges (spec §30 Half 3). The
 * listing page refreshes lazily only when a snapshot is stale; this
 * route is the on-demand refresh — the account page button posts
 * here, and it is the step the live test uses after Dan is given a
 * role in the test server.
 *
 * Always 200 with the caller's badges (possibly empty): a Discord or
 * DB failure leaves the last snapshot in place instead of erroring,
 * the same never-throw contract as the sync itself. The response says
 * whether the database is set up, so the caller can say so plainly.
 * A form post redirects back to /account; JSON gets the badges.
 */
export async function POST(request: Request) {
  const user = await currentUser();
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  if (!user) {
    if (wantsJson) return NextResponse.json({ ok: false, error: "Sign in with Discord first." }, { status: 401 });
    return NextResponse.redirect(new URL("/account?error=signin", request.url), 303);
  }
  // syncRoleBadgesForUser never throws — a Discord or DB failure
  // leaves the last snapshot in place and returns it.
  const badges = await syncRoleBadgesForUser(user.id);
  const unconfigured = !dbConfigured();
  if (wantsJson) {
    return NextResponse.json({
      ok: true,
      unconfigured,
      badges: badges.map((badge) => ({ ...roleBadgeDisplay(badge), tier: badge.tier, guildId: badge.guildId, serverName: badge.serverName, roleName: badge.roleName })),
    });
  }
  return NextResponse.redirect(new URL(`/account?badges=${unconfigured ? "unconfigured" : "refreshed"}`, request.url), 303);
}
