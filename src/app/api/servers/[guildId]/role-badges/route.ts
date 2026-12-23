import { NextResponse } from "next/server";
import { DatabaseUnavailableError, isDbNotSetupError } from "@/lib/db";
import { fetchGuildMember } from "@/lib/discord-guild";
import { canManageServer, getGuildConfig, GuildNotFoundError, NotManagerError } from "@/lib/guild-config";
import { isRoleBadgeTier, listRoleBadgeMappings, removeRoleBadgeMapping, setRoleBadgeMapping } from "@/lib/role-badges";
import { currentUser } from "@/lib/session";

/**
 * /api/servers/[guildId]/role-badges — the explicit per-server role →
 * tier mapping (spec §30 Half 3, migration 029). Role names differ by
 * server, so the mapping is configured per server instead of
 * hardcoded: a server owner/mod maps one of their Discord role ids to
 * gold / silver / bronze, and members holding that role show the tier
 * on Charsi, labeled by this server.
 *
 * The name fallback (a role called "Gold Seller" maps with no config)
 * covers the common case; this route is for servers whose role names
 * do not carry the tier in the name. Reads are public — a badge is
 * public standing — writes need the caller to be the server owner or
 * a staff role (the same canManageServer check as the settings
 * route). JSON only.
 *
 * GET: the server's mappings. POST { roleId, roleName, tier }: set
 * one. DELETE { roleId }: remove one.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  try {
    const mappings = await listRoleBadgeMappings(guildId);
    return NextResponse.json({ ok: true, guildId, mappings });
  } catch (error) {
    if (isDbNotSetupError(error) || error instanceof DatabaseUnavailableError) {
      return NextResponse.json({ ok: false, error: "Database migration 029 (role badges) is not applied yet." }, { status: 503 });
    }
    throw error;
  }
}

async function requireManager(guildId: string, userId: string) {
  const config = await getGuildConfig(guildId);
  if (!config) throw new GuildNotFoundError();
  const member = await fetchGuildMember(guildId, userId).catch(() => null);
  if (!canManageServer(userId, config, member?.roles ?? null)) throw new NotManagerError();
}

export async function POST(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const user = await currentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Sign in with Discord first." }, { status: 401 });
  let body: { roleId?: unknown; roleName?: unknown; tier?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read the request." }, { status: 400 });
  }
  if (typeof body.roleId !== "string" || typeof body.roleName !== "string" || !isRoleBadgeTier(body.tier)) {
    return NextResponse.json({ ok: false, error: "Send roleId, roleName, and tier (gold, silver, or bronze)." }, { status: 400 });
  }
  try {
    await requireManager(guildId, user.id);
    const mapping = await setRoleBadgeMapping({ guildId, roleId: body.roleId, roleName: body.roleName, tier: body.tier });
    return NextResponse.json({ ok: true, mapping });
  } catch (error) {
    if (error instanceof GuildNotFoundError) return NextResponse.json({ ok: false, error: error.message }, { status: 404 });
    if (error instanceof NotManagerError) return NextResponse.json({ ok: false, error: error.message }, { status: 403 });
    if (isDbNotSetupError(error) || error instanceof DatabaseUnavailableError) {
      return NextResponse.json({ ok: false, error: "Database migration 029 (role badges) is not applied yet." }, { status: 503 });
    }
    if (error instanceof Error) return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    throw error;
  }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const user = await currentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Sign in with Discord first." }, { status: 401 });
  let body: { roleId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Could not read the request." }, { status: 400 });
  }
  if (typeof body.roleId !== "string") return NextResponse.json({ ok: false, error: "Send roleId." }, { status: 400 });
  try {
    await requireManager(guildId, user.id);
    const removed = await removeRoleBadgeMapping(guildId, body.roleId);
    return NextResponse.json({ ok: true, removed });
  } catch (error) {
    if (error instanceof GuildNotFoundError) return NextResponse.json({ ok: false, error: error.message }, { status: 404 });
    if (error instanceof NotManagerError) return NextResponse.json({ ok: false, error: error.message }, { status: 403 });
    if (isDbNotSetupError(error) || error instanceof DatabaseUnavailableError) {
      return NextResponse.json({ ok: false, error: "Database migration 029 (role badges) is not applied yet." }, { status: 503 });
    }
    throw error;
  }
}
