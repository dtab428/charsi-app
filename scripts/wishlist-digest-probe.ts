/**
 * One-off probe for the proactive wishlist digest (Dec 25, ~03:34am):
 * builds the digest DM for one Discord user id from their real
 * wishlist and prints it. Dry-run by default — nothing is sent.
 * Pass --send to actually DM it (the bot token is read from the
 * environment only, never pasted here):
 *
 *   DISCORD_BOT_TOKEN=<redacted> npx tsx scripts/wishlist-digest-probe.ts 148966559056920577 --send
 *
 * Environment: DATABASE_URL (Neon) and the Upstash Redis pair the
 * wishlist store reads (UPSTASH_REDIS_REST_URL + TOKEN, or the KV_
 * equivalents). Run it with the app's env — e.g. `vercel env pull`
 * into .env.local first.
 *
 * Do not run --send against a real user without their okay — the DM
 * comes from the Charsi bot. For Dan, this is his own opt-in idea,
 * but the digest is off by default: the probe builds the message
 * from his wishlist regardless of his saved preference, so it only
 * previews what the cron WOULD send once he turns it on.
 */
import { listCollection } from "../src/lib/collection-store";
import { sendDiscordDM } from "../src/lib/discord";
import { buildWishlistDigest } from "../src/lib/wishlist-digest";

async function main(): Promise<number> {
  const userId = process.argv[2] ?? "";
  if (!/^[0-9]{5,25}$/.test(userId)) {
    console.error("Usage: DISCORD_BOT_TOKEN=<redacted> npx tsx scripts/wishlist-digest-probe.ts <discord-user-id> [--send]");
    return 1;
  }
  const send = process.argv.includes("--send");
  const origin = process.env.APP_ORIGIN?.trim() || "https://charsi-app.vercel.app";
  const entries = await listCollection(userId, "wishlists");
  const digest = buildWishlistDigest(entries, userId, origin);
  if (!digest) {
    console.log(JSON.stringify({ userId, total: entries.length, digest: null, note: "Wishlist is empty — no digest to send." }, null, 2));
    return 0;
  }
  console.log(JSON.stringify({ userId, total: digest.total, content: digest.content, embeds: digest.embeds, components: digest.components }, null, 2));
  if (!send) {
    console.log("Dry run — nothing sent. Pass --send to DM it.");
    return 0;
  }
  const result = await sendDiscordDM(userId, digest.embeds, digest.components, digest.content);
  console.log(JSON.stringify(result, null, 2));
  return result.ok ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
