import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { buildAnnouncementEmbed, sendChannelMessage } from "@/lib/discord";
import { getGuildConfig } from "@/lib/discord-scrape-store";
import { defaultTicketStore } from "@/lib/tickets";

/**
 * The embed builder, as an API (slice 10, spec §16.2): title / body /
 * optional image → one embed posted to a server's configured
 * announcements channel. Support-admin only, and only to a channel
 * the server configured — there is no free-form channel id here, so
 * an announcement can never be aimed at a server that never opted
 * one in. The queue page's announcement form posts here.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "discord-announcements");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  const guildId = typeof input.guildId === "string" ? input.guildId : "";
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const body = typeof input.body === "string" ? input.body.trim() : "";
  const imageUrl = typeof input.imageUrl === "string" && input.imageUrl.trim() ? input.imageUrl.trim() : null;
  if (!/^[0-9]{5,25}$/.test(guildId)) return Response.json({ error: "Pick a server." }, { status: 400 });
  if (!title || !body) return Response.json({ error: "An announcement needs a title and a body." }, { status: 400 });
  if (title.length > 256 || body.length > 4096) return Response.json({ error: "Title is 256 characters max, body 4,096." }, { status: 400 });
  if (imageUrl && !/^https?:\/\//.test(imageUrl)) return Response.json({ error: "The image must be an http(s) URL." }, { status: 400 });
  try {
    const admin = await defaultTicketStore.isAdmin(checked.user.id);
    if (!admin) return Response.json({ error: "Only a support admin posts announcements." }, { status: 403 });
    const config = await getGuildConfig(guildId);
    if (!config?.announcementsChannelId) {
      return Response.json({ error: "That server has no announcements channel configured." }, { status: 409 });
    }
    const result = await sendChannelMessage(config.announcementsChannelId, [buildAnnouncementEmbed({ title, body, imageUrl })]);
    if (!result.configured) return Response.json({ error: "Discord isn’t configured." }, { status: 503 });
    if (!result.ok) return Response.json({ error: result.error ?? "Discord did not accept the post." }, { status: 502 });
    return Response.json({ posted: true, guildId, channelId: config.announcementsChannelId }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
