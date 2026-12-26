import { NextResponse } from "next/server";
import { isDbNotSetupError } from "@/lib/db";
import { fetchGuildMember } from "@/lib/discord-guild";
import {
  BACKFILL_WINDOW_DAYS,
  backfillSummary,
  createBackfillRun,
  isBackfillWindowDays,
  listBackfillRuns,
  type BackfillRun,
} from "@/lib/discord-backfill";
import { canManageServer, getGuildConfig, listMonitoredChannels } from "@/lib/guild-config";
import { currentUser } from "@/lib/session";

/**
 * POST /api/servers/[guildId]/backfill — start an onboarding backfill
 * (Dan Dec 25): import the last 7 or 30 days of posts from opted-in
 * channels as draft listings, through the same pipeline as live
 * posts. Owner or staff only; the channels must already be opted in.
 *
 * Body (JSON or form): channelIds [snowflake, ...], windowDays 7 | 30.
 * Creates one run per channel (a live run for the same channel +
 * window is returned instead of duplicated). The runs are processed
 * by the 15-minute Discord pull, one bounded chunk per run per pull —
 * this route only queues them, so it answers at once. A form post
 * redirects back to the settings page.
 *
 * GET returns the server's recent runs (newest first) for the join +
 * settings pages; the pages read the store directly, this is for
 * JSON clients.
 */
export async function POST(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const user = await currentUser();
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const fail = (status: number, message: string) => {
    if (wantsJson) return NextResponse.json({ ok: false, error: message }, { status });
    return NextResponse.redirect(new URL(`/servers/${guildId}/settings?error=${encodeURIComponent(message)}`, request.url), 303);
  };
  if (!user) return fail(401, "Sign in with Discord first.");

  let channelIds: string[] = [];
  let windowDays: unknown = 7;
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as { channelIds?: unknown; windowDays?: unknown };
      if (Array.isArray(body.channelIds)) channelIds = body.channelIds.filter((entry): entry is string => typeof entry === "string");
      windowDays = body.windowDays;
    } else {
      const form = await request.formData();
      channelIds = form.getAll("channelIds").map(String);
      const raw = form.get("windowDays");
      windowDays = typeof raw === "string" ? Number(raw) : 7;
    }
  } catch {
    return fail(400, "Could not read the backfill form.");
  }
  if (!isBackfillWindowDays(windowDays)) {
    return fail(400, `Pick a window — last ${BACKFILL_WINDOW_DAYS.join(" or ")} days.`);
  }
  channelIds = [...new Set(channelIds.map((id) => id.trim()).filter(Boolean))];
  if (channelIds.length === 0) return fail(400, "Pick at least one channel to import past posts from.");

  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config || !config.enabled) return fail(404, "That server is not enlisted on Charsi.");
  // Staff check needs the caller's roles in the guild; when the bot
  // token is unset the member cannot be read and only the owner passes.
  const member = await fetchGuildMember(guildId, user.id).catch(() => null);
  if (!canManageServer(user.id, config, member?.roles ?? null)) {
    return fail(403, "Only the stakeholder who enlisted this server can import past posts.");
  }
  const enabled = new Set(
    (await listMonitoredChannels(guildId).catch(() => [])).filter((channel) => channel.enabled).map((channel) => channel.channelId),
  );
  const notOptedIn = channelIds.filter((id) => !enabled.has(id));
  if (notOptedIn.length > 0) {
    return fail(400, "Those channels are not opted in — opt them in from the storefront settings first.");
  }

  const runs: BackfillRun[] = [];
  try {
    for (const channelId of channelIds) {
      const run = await createBackfillRun({ guildId, channelId, windowDays, createdBy: user.id });
      if (!run) return fail(503, "Database migration 038 (onboarding backfill) is not applied yet.");
      runs.push(run);
    }
  } catch (error) {
    if (isDbNotSetupError(error)) return fail(503, "Database migration 038 (onboarding backfill) is not applied yet.");
    return fail(500, "Could not start the import. Try again.");
  }
  if (wantsJson) {
    return NextResponse.json({
      ok: true,
      runs: runs.map((run) => ({ ...run, summary: backfillSummary(run) })),
    });
  }
  return NextResponse.redirect(new URL(`/servers/${guildId}/settings?saved=1`, request.url), 303);
}

export async function GET(_request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const user = await currentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Sign in with Discord first." }, { status: 401 });
  const config = await getGuildConfig(guildId).catch(() => null);
  if (!config || !config.enabled) return NextResponse.json({ ok: false, error: "That server is not enlisted on Charsi." }, { status: 404 });
  const member = await fetchGuildMember(guildId, user.id).catch(() => null);
  if (!canManageServer(user.id, config, member?.roles ?? null)) {
    return NextResponse.json({ ok: false, error: "Only the stakeholder who enlisted this server can see past-post imports." }, { status: 403 });
  }
  const runs = await listBackfillRuns(guildId).catch(() => []);
  return NextResponse.json({ ok: true, runs: runs.map((run) => ({ ...run, summary: backfillSummary(run) })) });
}
