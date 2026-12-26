/**
 * Seed Dan's eight scanner-card watches as Charsi watches (Dec 25
 * ~00:04am): 19 wishlist favorites from src/lib/dan-watches.ts,
 * Discord DM alerts on, notification preferences with DM on.
 *
 * The wishlist is the only watch, so this script seeds favorites
 * and nothing else.
 *
 *   npx tsx scripts/seed-dan-watches.ts 148966559056920577
 *
 * (Dan's Discord user ID, received Dec 25 ~00:20am EST. The script
 * still takes it as an argument — no id, no seed — so it stays
 * reusable for any user.)
 *
 * Environment: DATABASE_URL (Neon) and the Upstash Redis pair the
 * wishlist store reads (UPSTASH_REDIS_REST_URL + TOKEN, or the KV_
 * equivalents). Run it with the app's env — e.g. `vercel env pull`
 * into .env.local first, or export them from the Vercel dashboard.
 *
 * No migration is needed to run this: favorites live in the
 * wishlist store and the user_alerts row, not in migration 035's
 * tables.
 *
 * DM delivery needs nothing else: the bot shares the test server
 * with Dan, so it can open a DM to him. (If DMs fail, the likely
 * cause is the stale DISCORD_BOT_TOKEN — the pull fix now surfaces
 * the real status instead of guessing.)
 *
 * Idempotent: re-running it adds only what is missing, so it is
 * safe to run again after a partial failure. Forward-only by
 * construction: favorites are stamped now, so nothing from before
 * the seed ever alerts.
 *
 * This script sends NOTHING. No DM, no test ping — the first DM Dan
 * gets from the bot must be a real alert, not a test. Test the DM
 * path in the test server first (scripts/discord-dm-probe.ts, test
 * user only).
 */
import { addToCollection, listCollection } from "../src/lib/collection-store";
import { danWatchFavorites } from "../src/lib/dan-watches";
import { setAlertsForDiscord } from "../src/lib/favorites-store";
import { getNotificationPreferences, saveNotificationPreferences } from "../src/lib/notifications";

async function main(): Promise<number> {
  const userId = process.argv[2] ?? "";
  if (!/^[0-9]{5,25}$/.test(userId)) {
    console.error("Usage: npx tsx scripts/seed-dan-watches.ts <discord-user-id>");
    console.error("Dan's Discord user ID is still unknown — the seed is blocked until it is known. Do not guess one.");
    return 1;
  }
  if (!process.env.DATABASE_URL?.trim()) {
    console.error("DATABASE_URL is not set — run with the app's env (see the header comment).");
    return 1;
  }

  // 1. Wishlist favorites (grade- + print-scoped).
  const existingEntries = await listCollection(userId, "wishlists");
  const hasFavorite = (cardId: string, printSlug: string, grade: string): boolean =>
    existingEntries.some(
      (entry) =>
        entry.cardId === cardId &&
        (entry.printing ?? "") === printSlug &&
        entry.kind === "graded" &&
        (entry.company ?? "").toUpperCase() === "PSA" &&
        entry.grade === grade,
    );
  let favoritesAdded = 0;
  let favoritesExisting = 0;
  for (const favorite of danWatchFavorites()) {
    if (hasFavorite(favorite.cardId, favorite.printSlug, favorite.grade)) {
      favoritesExisting += 1;
      continue;
    }
    await addToCollection(userId, {
      cardId: favorite.cardId,
      kind: "graded",
      company: "PSA",
      grade: favorite.grade,
      printing: favorite.printSlug || null,
      wear: null,
      quantity: 1,
      maxPriceCents: null,
    }, "wishlists");
    favoritesAdded += 1;
  }

  // 2. Alerts on, Discord DM channel (the favorites-alerts cron reads
  // user_alerts; the feed fan-out reads notification_preferences).
  const alerts = await setAlertsForDiscord(userId, { enabled: true, channel: "discord" });
  if (!alerts) {
    console.error("Could not turn alerts on — the user_alerts row did not save (migration 014?). Favorites above still landed.");
  }
  const prefs = await getNotificationPreferences(userId);
  await saveNotificationPreferences(userId, { ...prefs, discordDm: true });

  console.log(
    JSON.stringify(
      {
        userId,
        favoritesAdded,
        favoritesExisting,
        alertsOn: alerts?.enabled === true,
        alertsChannel: alerts?.channel ?? null,
      },
      null,
      2,
    ),
  );
  console.log("Seed done. Nothing was sent — the first DM Dan gets must be a real alert.");
  return 0;
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
