import { NextResponse } from "next/server";
import { isDbNotSetupError } from "@/lib/db";
import { createBackfillRun, isBackfillWindowDays } from "@/lib/discord-backfill";
import { AlreadyEnlistedError, BotNotInGuildError, enlistServer, NotServerMemberError, updateGuildSettings } from "@/lib/guild-config";
import { appOrigin, currentUser } from "@/lib/session";

/**
 * POST /api/servers — enlist a server (slice 11, spec §26 A1; step 3
 * of the §35 join flow). The owner sign-up page posts here (form)
 * and API clients post JSON. Verifies the bot is in the guild and
 * the caller owns it, then enlistServer upserts the guild config
 * and the storefront goes live. The free 30-day pilot starts here;
 * the $19/month subscription is set up in step 4
 * (POST /api/servers/[guildId]/subscription, test mode only).
 *
 * Step 3 also opts channels in: `channels` (JSON) or `channels`
 * (form, repeatable) are added as monitored channels via the same
 * channel add/remove as the settings page (§15.5 — the DB row is
 * the opt-in; a channel with no row is never read). A form post
 * lands on step 4 of the join flow; a JSON post returns the
 * storefront URL plus the step-4 URL.
 *
 * An already-enlisted server is not re-enlisted (enlistServer
 * throws AlreadyEnlistedError): a form post lands on My servers
 * with a notice, a JSON post gets a 409 with the storefront URL —
 * the caller already has what they need there.
 *
 * Onboarding backfill (Dan Dec 25): `backfill` (form) or
 * `backfillDays` (JSON) — "none" (default, forward-only), 7 or 30 —
 * also imports the last week/month of posts from the channels just
 * opted in, as drafts. Best-effort: a failed start never fails the
 * enlistment.
 */
export async function POST(request: Request) {
  const origin = appOrigin(request);
  const user = await currentUser();
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const fail = (status: number, message: string) => {
    if (wantsJson) return NextResponse.json({ ok: false, error: message }, { status });
    const url = new URL("/servers/join", origin);
    url.searchParams.set("error", message);
    return NextResponse.redirect(url, 303);
  };
  if (!user) return fail(401, "Sign in with Discord first.");

  let guildId = "";
  let categories: string[] = [];
  let channels: string[] = [];
  let backfillDays: unknown = "none";
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as { guildId?: unknown; categories?: unknown; channels?: unknown; backfillDays?: unknown };
      guildId = typeof body.guildId === "string" ? body.guildId : "";
      categories = Array.isArray(body.categories) ? body.categories.filter((entry): entry is string => typeof entry === "string") : [];
      channels = Array.isArray(body.channels) ? body.channels.filter((entry): entry is string => typeof entry === "string") : [];
      backfillDays = body.backfillDays ?? "none";
    } else {
      const form = await request.formData();
      guildId = String(form.get("guildId") ?? "");
      categories = form.getAll("categories").map(String);
      channels = form.getAll("channels").map(String);
      const rawBackfill = form.get("backfill");
      backfillDays = typeof rawBackfill === "string" ? Number(rawBackfill) : "none";
    }
  } catch {
    return fail(400, "Could not read the sign-up form.");
  }

  try {
    const { config, created } = await enlistServer({ guildId, ownerId: user.id, categories });
    if (channels.length > 0) {
      // Best-effort: the enlistment stands even if a channel opt-in
      // fails — the owner can add channels later from settings.
      try {
        await updateGuildSettings({ guildId: config.guildId, userId: user.id, memberRoles: null, addChannels: channels });
      } catch {
        // Enlisted; channels can be added from the settings page.
      }
    }
    // Onboarding backfill (Dan Dec 25): the owner can opt to also
    // import the last 7 or 30 days of posts from the channels just
    // opted in — same pipeline as live posts, as drafts. Best-effort
    // too: the enlistment stands if a run can't start, and the owner
    // can run it later from the storefront settings.
    if (isBackfillWindowDays(backfillDays)) {
      for (const channelId of channels) {
        await createBackfillRun({ guildId: config.guildId, channelId, windowDays: backfillDays, createdBy: user.id }).catch(() => null);
      }
    }
    if (wantsJson) {
      return NextResponse.json({ ok: true, created, guildId: config.guildId, storefrontUrl: `/servers/${config.guildId}`, nextStepUrl: `/servers/join?step=4&guild=${config.guildId}` });
    }
    const url = new URL("/servers/join", origin);
    url.searchParams.set("step", "4");
    url.searchParams.set("guild", config.guildId);
    return NextResponse.redirect(url, 303);
  } catch (error) {
    if (error instanceof AlreadyEnlistedError) {
      if (wantsJson) {
        return NextResponse.json({ ok: false, error: error.message, alreadyEnlisted: true, storefrontUrl: `/servers/${guildId}` }, { status: 409 });
      }
      const url = new URL("/servers/my", origin);
      url.searchParams.set("alreadyEnlisted", guildId);
      return NextResponse.redirect(url, 303);
    }
    if (error instanceof BotNotInGuildError || error instanceof NotServerMemberError) return fail(403, error.message);
    if (error instanceof Error && error.message.includes("server id")) return fail(400, error.message);
    if (isDbNotSetupError(error)) return fail(503, "Database migration 019 (storefronts) is not applied yet.");
    return fail(500, "Could not enlist the server. Try again.");
  }
}
