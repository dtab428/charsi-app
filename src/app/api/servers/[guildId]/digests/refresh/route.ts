import { NextResponse } from "next/server";
import { isDbNotSetupError } from "@/lib/db";
import { fetchGuildMember } from "@/lib/discord-guild";
import { canManageServer, getGuildConfig, GuildNotFoundError, isCharsiAdmin, NotManagerError } from "@/lib/guild-config";
import { guardWrite } from "@/lib/market-guard";
import { refreshDigest, refreshStatusMessage, type DigestPeriod } from "@/lib/server-digest";

const PERIODS: DigestPeriod[] = ["daily", "weekly", "monthly"];

function asPeriod(value: unknown): DigestPeriod {
  return typeof value === "string" && (PERIODS as string[]).includes(value) ? (value as DigestPeriod) : "weekly";
}

/**
 * POST /api/servers/[guildId]/digests/refresh — the manual "Check
 * again" button on a server's digest page (slice 24 follow-up).
 *
 * Re-runs digest generation for that server's current period (the
 * last complete window, same as the page and the cron). The caller
 * must be the server's owner, a staff role, or the Charsi admin —
 * one server's owner can never regenerate another server's digest.
 *
 * Body: { period?: "daily" | "weekly" | "monthly" } (default weekly,
 * matching the digest page). Response: { ok, status, period,
 * periodStart, periodEnd, newMessages, newListings, generatedAt,
 * message } — status is "regenerated" (fresh digest stored and
 * shown), "nothing-new" (no posts/listings since the stored digest),
 * "quiet" (no content in the window at all), or "checked-recently"
 * (last generation was minutes ago; try again shortly). Nothing-new
 * and quiet spend no Gemini call and invent nothing.
 */
export async function POST(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const guard = await guardWrite(request, "digest-refresh");
  if ("response" in guard) return guard.response;
  const user = guard.user;

  let body: { period?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read the request." }, { status: 400 });
  }
  const period = asPeriod(body.period);

  try {
    const config = await getGuildConfig(guildId);
    if (!config) throw new GuildNotFoundError();
    const member = await fetchGuildMember(guildId, user.id).catch(() => null);
    if (!canManageServer(user.id, config, member?.roles ?? null) && !isCharsiAdmin(user.id)) {
      throw new NotManagerError();
    }
    const result = await refreshDigest(guildId, period, config.name);
    return NextResponse.json({
      ok: true,
      status: result.status,
      period,
      periodStart: result.digest?.periodStart ?? null,
      periodEnd: result.digest?.periodEnd ?? null,
      newMessages: result.newMessages,
      newListings: result.newListings,
      generatedAt: result.digest?.generatedAt ?? null,
      message: refreshStatusMessage(result),
    });
  } catch (error) {
    if (error instanceof GuildNotFoundError) return NextResponse.json({ ok: false, error: error.message }, { status: 404 });
    if (error instanceof NotManagerError) return NextResponse.json({ ok: false, error: error.message }, { status: 403 });
    if (isDbNotSetupError(error)) {
      return NextResponse.json({ ok: false, error: "Database migration 032 (server digests) is not applied yet." }, { status: 503 });
    }
    return NextResponse.json({ ok: false, error: "Could not check again right now." }, { status: 500 });
  }
}
