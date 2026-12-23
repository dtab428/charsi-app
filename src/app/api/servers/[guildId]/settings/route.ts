import { NextResponse } from "next/server";
import { isDbNotSetupError } from "@/lib/db";
import { fetchGuildMember } from "@/lib/discord-guild";
import { GuildNotFoundError, NotManagerError, updateGuildSettings } from "@/lib/guild-config";
import { currentUser } from "@/lib/session";

/**
 * POST /api/servers/[guildId]/settings — owner + mods manage the
 * storefront (slice 11, spec §16.3): branding, and which channels the
 * bot listens to. Custom domain is a paid-tier feature — later, not
 * here. Billing never changes through this route (slice 12).
 *
 * Body (JSON or form): branding { bannerUrl, iconUrl, primaryColor,
 * accentColor, theme }, addChannels [snowflake, ...], removeChannels
 * [snowflake, ...]. Form posts redirect back to the settings page.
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

  let branding: unknown;
  let addChannels: string[] = [];
  let removeChannels: string[] = [];
  try {
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as { branding?: unknown; addChannels?: unknown; removeChannels?: unknown };
      branding = body.branding;
      if (Array.isArray(body.addChannels)) addChannels = body.addChannels.filter((entry): entry is string => typeof entry === "string");
      if (Array.isArray(body.removeChannels)) removeChannels = body.removeChannels.filter((entry): entry is string => typeof entry === "string");
    } else {
      const form = await request.formData();
      // The branding form carries branding fields; the channel add/remove
      // forms do not — only build a branding patch when the form actually
      // carries one, or an empty patch would wipe the stored branding.
      const hasBranding = ["bannerUrl", "iconUrl", "primaryColor", "accentColor", "theme"].some((key) => form.has(key));
      branding = hasBranding
        ? {
            bannerUrl: form.get("bannerUrl") || undefined,
            iconUrl: form.get("iconUrl") || undefined,
            primaryColor: form.get("primaryColor") || undefined,
            accentColor: form.get("accentColor") || undefined,
            theme: form.get("theme") || undefined,
          }
        : undefined;
      const add = form.get("addChannel");
      if (typeof add === "string" && add.trim()) addChannels = [add.trim()];
      removeChannels = form.getAll("removeChannels").map(String);
    }
  } catch {
    return fail(400, "Could not read the settings form.");
  }

  // Staff check needs the caller's roles in the guild; when the bot
  // token is unset the member cannot be read and only the owner passes.
  const member = await fetchGuildMember(guildId, user.id).catch(() => null);
  try {
    const config = await updateGuildSettings({ guildId, userId: user.id, memberRoles: member?.roles ?? null, branding, addChannels, removeChannels });
    if (wantsJson) return NextResponse.json({ ok: true, guildId: config.guildId, storefrontUrl: `/servers/${config.guildId}` });
    return NextResponse.redirect(new URL(`/servers/${guildId}/settings?saved=1`, request.url), 303);
  } catch (error) {
    if (error instanceof GuildNotFoundError) return fail(404, error.message);
    if (error instanceof NotManagerError) return fail(403, error.message);
    if (isDbNotSetupError(error)) return fail(503, "Database migration 019 (storefronts) is not applied yet.");
    return fail(500, "Could not save the settings. Try again.");
  }
}
