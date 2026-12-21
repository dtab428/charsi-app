/**
 * Register the Charsi slash commands with Discord, guild-scoped for
 * instant registration (spec slice 2). Run once the bot token exists —
 * the token is read from the environment only, and is never pasted here
 * or committed anywhere:
 *
 *   DISCORD_BOT_TOKEN=... DISCORD_CLIENT_ID=... DISCORD_GUILD_ID=... npx tsx scripts/discord-register-commands.ts
 *
 * DISCORD_GUILD_ID is the test server (or LowPopping) id: turn on
 * Developer Mode in Discord, right-click the server → Copy Server ID.
 * Guild commands appear immediately; global registration (pass
 * --global) takes up to an hour to propagate and is a later step.
 * Re-running the script replaces the guild's command list.
 */
import { SLASH_COMMANDS } from "../src/lib/discord-interactions";

async function main(): Promise<number> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  const appId = process.env.DISCORD_CLIENT_ID?.trim();
  const guildId = process.env.DISCORD_GUILD_ID?.trim();
  const global = process.argv.includes("--global");
  if (!token || !appId) {
    console.error("Set DISCORD_BOT_TOKEN and DISCORD_CLIENT_ID in the environment first.");
    return 1;
  }
  if (!global && !guildId) {
    console.error("Set DISCORD_GUILD_ID for guild registration, or pass --global.");
    return 1;
  }
  const url = global
    ? `https://discord.com/api/v10/applications/${appId}/commands`
    : `https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`;
  const response = await fetch(url, {
    method: "PUT",
    headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
    body: JSON.stringify(SLASH_COMMANDS),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    console.error(`Discord refused the registration (${response.status}): ${await response.text()}`);
    return 1;
  }
  const registered = (await response.json()) as { name?: unknown }[];
  console.log(`Registered ${registered.length} command(s) ${global ? "globally" : `in guild ${guildId}`}: ${registered.map((c) => c.name).join(", ")}`);
  return 0;
}

main().then((code) => process.exit(code));
