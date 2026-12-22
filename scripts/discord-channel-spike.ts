/**
 * Discord channel-history spike (slice 7): confirm the REST pull works
 * before the cron is relied on. Run locally with env vars only:
 *
 *   DISCORD_BOT_TOKEN=<bot token> DISCORD_CHANNEL_ID=<channel id> npx tsx scripts/discord-channel-spike.ts
 *
 * The token is never printed. The channel id comes from Discord with
 * Developer Mode on — right-click the channel → Copy Channel ID.
 * Exits 0 when the pull returns messages with readable content, 1
 * otherwise, with a hint about what to fix.
 */
import { fetchChannelMessages, isSnowflake, picturesOfMessage } from "../src/lib/discord-scrape";

const token = process.env.DISCORD_BOT_TOKEN?.trim();
const channelId = process.env.DISCORD_CHANNEL_ID?.trim();

if (!token) {
  console.error("Set DISCORD_BOT_TOKEN first. The token is the one from the Discord Developer Portal (Bot page → Reset Token).");
  process.exit(1);
}
if (!channelId || !isSnowflake(channelId)) {
  console.error("Set DISCORD_CHANNEL_ID to the channel id (Developer Mode → right-click the channel → Copy Channel ID).");
  process.exit(1);
}

const result = await fetchChannelMessages(channelId, { limit: 10 });
console.log(`configured: ${result.configured}`);
console.log(`ok: ${result.ok}`);
if (result.error) console.log(`error: ${result.error}`);
console.log(`messages: ${result.messages.length}`);
const withContent = result.messages.filter((message) => message.content.trim() !== "").length;
const withPictures = result.messages.filter((message) => picturesOfMessage(message).length > 0).length;
console.log(`with content: ${withContent}`);
console.log(`with pictures: ${withPictures}`);
console.log(`contentEmpty: ${result.contentEmpty}`);
const first = result.messages[0];
if (first) console.log(`first message id: ${first.id} author: ${first.author.username}`);
if (result.ok && result.messages.length > 0 && withContent === 0) {
  console.log("Verdict: messages arrived but every one is blank. Turn on the Message Content intent for the Charsi app in the Discord Developer Portal (Bot page) and run this again.");
  process.exit(1);
}
if (result.ok && result.messages.length === 0) {
  console.log("Verdict: no messages came back. The channel may be empty, or the bot is missing Read Message History (and View Channel) there.");
  process.exit(1);
}
if (!result.ok) {
  console.log("Verdict: the pull failed — see the error above.");
  process.exit(1);
}
console.log("Verdict: the REST pull works — content and pictures come back. Slice 7 can draft from this channel.");
