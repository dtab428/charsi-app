import { NextResponse } from "next/server";
import { fetchGuild, fetchGuildChannels } from "@/lib/discord-guild";
import { guardAuthed, noStore } from "@/lib/market-guard";

/**
 * GET /api/servers/[guildId]/bot-status — has the bot joined this
 * server yet, and what channels can it see?
 *
 * The join page's "Authorize the bot" link opens Discord's own
 * authorize screen in a new tab — there is no redirect back to
 * Charsi, so the join tab has to notice the change itself. The
 * channels checklist polls this route (and re-checks when the tab
 * regains focus) until the bot shows up, then renders the list with
 * no manual reload.
 *
 * Read-only: it never writes to the database, so authorizing twice
 * or refreshing mid-flow cannot create duplicate guild/channel rows
 * — enlistment itself still happens once, on the join form's POST
 * to /api/servers, which upserts. Response: { ok, botIn, channels }
 * — botIn is false when the bot is not in the server (or Discord
 * cannot be reached); channels is [] in that case, and also when
 * the bot is in but the server has no text/forum/announcement
 * channels for it to read. Signed-in users only, same exposure as
 * the join page's own server-side channel fetch.
 */
export async function GET(request: Request, { params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const guard = await guardAuthed(request, "bot-status");
  if ("response" in guard) return guard.response;
  const guild = await fetchGuild(guildId);
  if (!guild) {
    return NextResponse.json({ ok: true, botIn: false, channels: [] }, { headers: noStore });
  }
  const channels = await fetchGuildChannels(guildId);
  return NextResponse.json(
    { ok: true, botIn: true, channels: channels.map((channel) => ({ id: channel.id, name: channel.name })) },
    { headers: noStore },
  );
}
