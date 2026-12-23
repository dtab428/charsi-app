import { NextResponse } from "next/server";
import { isDbNotSetupError } from "@/lib/db";
import { BotNotInGuildError, enlistServer, NotServerOwnerError } from "@/lib/guild-config";
import { appOrigin, currentUser } from "@/lib/session";

/**
 * POST /api/servers — enlist a server (slice 11, spec §26 A1). The owner
 * sign-up page posts here (form) and API clients post JSON. Verifies the
 * bot is in the guild and the caller owns it, then enlistServer upserts
 * the guild config and the storefront goes live. No payment is collected
 * here — billing status starts as the free 30-day pilot (slice 12).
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
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as { guildId?: unknown; categories?: unknown };
      guildId = typeof body.guildId === "string" ? body.guildId : "";
      categories = Array.isArray(body.categories) ? body.categories.filter((entry): entry is string => typeof entry === "string") : [];
    } else {
      const form = await request.formData();
      guildId = String(form.get("guildId") ?? "");
      categories = form.getAll("categories").map(String);
    }
  } catch {
    return fail(400, "Could not read the sign-up form.");
  }

  try {
    const { config, created } = await enlistServer({ guildId, ownerId: user.id, categories });
    if (wantsJson) {
      return NextResponse.json({ ok: true, created, guildId: config.guildId, storefrontUrl: `/servers/${config.guildId}` });
    }
    return NextResponse.redirect(`${origin}/servers/${config.guildId}`, 303);
  } catch (error) {
    if (error instanceof BotNotInGuildError || error instanceof NotServerOwnerError) return fail(403, error.message);
    if (error instanceof Error && error.message.includes("server id")) return fail(400, error.message);
    if (isDbNotSetupError(error)) return fail(503, "Database migration 019 (storefronts) is not applied yet.");
    return fail(500, "Could not enlist the server. Try again.");
  }
}
