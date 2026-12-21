/**
 * One-off probe for the Discord DM sender (spec slice 0): opens a DM to
 * one Discord user id and sends a test alert embed. Run once the bot
 * token exists — the token is read from the environment only, and is
 * never pasted here or committed anywhere:
 *
 *   DISCORD_BOT_TOKEN=... npx tsx scripts/discord-dm-probe.ts <discord-user-id>
 *
 * It sends one clearly-marked test message. Do not run it against a
 * real user without their okay — the DM comes from the Charsi bot.
 */
import { buildAlertDMEmbeds, sendDiscordDM } from "../src/lib/discord";

async function main(): Promise<number> {
  const userId = process.argv[2] ?? "";
  if (!/^[0-9]{5,25}$/.test(userId)) {
    console.error("Usage: DISCORD_BOT_TOKEN=... npx tsx scripts/discord-dm-probe.ts <discord-user-id>");
    return 1;
  }
  const embeds = buildAlertDMEmbeds([
    {
      cardName: "Charsi DM probe — test listing, not a real alert",
      printLabel: "",
      priceCents: 12345,
      url: "https://charsi-app.vercel.app",
    },
  ]);
  const result = await sendDiscordDM(userId, embeds);
  console.log(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

main().then((code) => process.exit(code));
