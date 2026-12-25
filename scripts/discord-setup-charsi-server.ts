/**
 * Charsi server setup (Dan, Dec 24 ~11:52pm): find the NEW "Charsi"
 * Discord server, confirm the bot is in it, and create the public
 * feed channels — #sales (something sold on the site) and
 * #new-listings (something posted) — so the site feels alive.
 *
 * Run locally with env vars only:
 *
 *   DISCORD_BOT_TOKEN=<bot token> npx tsx scripts/discord-setup-charsi-server.ts
 *
 * The token is never printed. The bot token must be FRESH — the one
 * stored in Vercel is stale (set Dec 21, returns 401); if this
 * script reports 401, paste a fresh token from the Discord Developer
 * Portal (Bot page → Reset Token) and run it again.
 *
 * What it does:
 *   1. GET /users/@me — the bot's id (also the OAuth client id).
 *   2. GET /users/@me/guilds — find the server named "Charsi"
 *      (case-insensitive). If it is not there, prints the invite
 *      URL Dan must open (bot scope, View Channel + Send Messages +
 *      Embed Links + Read Message History + Manage Channels) and
 *      exits 1 — it never guesses a server.
 *   3. GET /guilds/{id}/channels — create #sales and #new-listings
 *      if they do not exist yet (public, with topics), reusing the
 *      ones already there.
 *   4. Prints the guild id, the channel ids, and the exact Neon SQL
 *      to point the server's discord_servers row at them — paste it
 *      into the Neon SQL Editor (migration 048 must be applied
 *      first, for listings_feed_channel_id).
 *   5. Notes the gateway needs no privileged intent: it fetches
 *      addressed messages back over REST (always includes content),
 *      so Message Content can stay off.
 */
import { createGuildTextChannel } from "../src/lib/discord";

const DISCORD_API = "https://discord.com/api/v10";
const SERVER_NAME = "Charsi";
const CHANNELS = [
  { name: "sales", topic: "What sold on Charsi — every sale, as it happens." },
  { name: "new-listings", topic: "New on Charsi — every listing, as it is posted." },
] as const;

const token = process.env.DISCORD_BOT_TOKEN?.trim();
if (!token) {
  console.error("Set DISCORD_BOT_TOKEN first. The token is the one from the Discord Developer Portal (Bot page → Reset Token).");
  process.exit(1);
}

async function discord(path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${DISCORD_API}${path}`, {
    headers: { authorization: `Bot ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  const body = (await res.json().catch(() => null)) as unknown;
  return { status: res.status, body };
}

const me = await discord("/users/@me");
if (me.status === 401) {
  console.error("Discord rejected the token (401). Paste a fresh bot token from the Discord Developer Portal (Bot page → Reset Token) and run this again.");
  process.exit(1);
}
if (me.status !== 200 || typeof (me.body as { id?: unknown }).id !== "string") {
  console.error(`GET /users/@me failed (${me.status}). Check the token and try again.`);
  process.exit(1);
}
const botId = (me.body as { id: string; username?: string }).id;
console.log(`Bot: @${(me.body as { username?: string }).username ?? "?"} (${botId})`);

const guilds = await discord("/users/@me/guilds");
if (guilds.status !== 200 || !Array.isArray(guilds.body)) {
  console.error(`GET /users/@me/guilds failed (${guilds.status}).`);
  process.exit(1);
}
type Guild = { id: string; name: string };
const charsi = (guilds.body as Guild[]).find((g) => g.name.toLowerCase() === SERVER_NAME.toLowerCase());
if (!charsi) {
  console.log(`The bot is in ${(guilds.body as Guild[]).length} server(s), but none is named "${SERVER_NAME}".`);
  console.log("Dan needs to add the bot to the Charsi server first. Open this invite link (logged in as the server owner):");
  console.log(`https://discord.com/oauth2/authorize?client_id=${botId}&scope=bot&permissions=86008`);
  console.log("Permissions: View Channel + Send Messages + Embed Links + Read Message History + Manage Channels.");
  console.log("Then run this script again.");
  process.exit(1);
}
console.log(`Charsi server: "${charsi.name}" (guild id ${charsi.id})`);

const channels = await discord(`/guilds/${charsi.id}/channels`);
if (channels.status !== 200 || !Array.isArray(channels.body)) {
  console.error(`GET /guilds/${charsi.id}/channels failed (${channels.status}) — the bot may lack access to the server.`);
  process.exit(1);
}
type Channel = { id: string; name: string; type: number };
const existing = (channels.body as Channel[]).filter((c) => c.type === 0);
const ids: Record<string, string> = {};
for (const spec of CHANNELS) {
  const found = existing.find((c) => c.name === spec.name);
  if (found) {
    console.log(`#${spec.name} already exists (${found.id})`);
    ids[spec.name] = found.id;
    continue;
  }
  const created = await createGuildTextChannel(charsi.id, spec.name, spec.topic);
  if (!created.ok || !created.channelId) {
    console.error(`Could not create #${spec.name}: ${created.error ?? "unknown"}. The bot needs Manage Channels in the server.`);
    process.exit(1);
  }
  console.log(`Created #${spec.name} (${created.channelId})`);
  ids[spec.name] = created.channelId;
}

console.log("");
console.log("Paste this into the Neon SQL Editor (migration 048 applied first):");
console.log(`INSERT INTO discord_servers (guild_id, name) VALUES ('${charsi.id}', 'Charsi')`);
console.log(`  ON CONFLICT (guild_id) DO UPDATE SET name = EXCLUDED.name;`);
console.log(`UPDATE discord_servers`);
console.log(`  SET announcements_channel_id = '${ids["sales"]}',`);
console.log(`      listings_feed_channel_id = '${ids["new-listings"]}'`);
console.log(`  WHERE guild_id = '${charsi.id}';`);
console.log("");
console.log("The gateway worker needs no privileged intent: it fetches");
console.log("addressed messages back over REST, which always includes");
console.log("content — Message Content can stay off.");
