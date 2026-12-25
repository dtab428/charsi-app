/**
 * Seed Dan's eight scanner-card watches as Charsi watches (Dec 25
 * ~00:04am): 19 wishlist favorites from src/lib/dan-watches.ts,
 * Discord DM alerts on, notification preferences with DM on.
 *
 * Saved searches are gone (Dec 25, ~02:53am — the wishlist is the
 * only watch), so this script creates NONE. Instead it reconciles:
 * it deletes the 19 card-scoped saved searches that used to duplicate
 * the favorites, so Dan never double-alerts on the same card. Only
 * searches whose (card, print, grade) matches one of the favorites
 * are removed — anything else in the table is left alone (the table
 * itself is NOT deleted; it is deprecated, not dropped).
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
 * The reconcile reads the saved_searches table, so it needs
 * migration 035 applied in Neon first. The wishlist favorites and
 * the user_alerts row land without it, but the reconcile would not
 * run — so apply 035, then run this.
 *
 * DM delivery needs nothing else: the bot shares the test server
 * with Dan, so it can open a DM to him. (If DMs fail, the likely
 * cause is the stale DISCORD_BOT_TOKEN — the pull fix now surfaces
 * the real status instead of guessing.)
 *
 * Idempotent: re-running it adds only what is missing and removes
 * only what still duplicates, so it is safe to run again after a
 * partial failure. Forward-only by construction: favorites are
 * stamped now, so nothing from before the seed ever alerts.
 *
 * This script sends NOTHING. No DM, no test ping — the first DM Dan
 * gets from the bot must be a real alert, not a test. Test the DM
 * path in the test server first (scripts/discord-dm-probe.ts, test
 * user only).
 */
import { addToCollection, listCollection } from "../src/lib/collection-store";
import { danWatchFavorites } from "../src/lib/dan-watches";
import { setAlertsForDiscord } from "../src/lib/favorites-store";
import { deleteSavedSearch, getNotificationPreferences, listSavedSearches, saveNotificationPreferences } from "../src/lib/notifications";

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

  // 2. Reconcile (Dec 25, ~02:53am — saved searches are gone):
  // delete the card-scoped saved searches that duplicate the
  // favorites above, so one listing/sale never alerts twice. Only
  // precise duplicates go — a search whose (card, print, grade)
  // matches a favorite. Anything else stays in the (deprecated)
  // table, untouched. No max-price cap anywhere: Umbreon ex's
  // $2,000–$2,500 range rides in the watch note, and a cap would
  // drop above-range listings.
  const favorites = danWatchFavorites();
  const existingSearches = await listSavedSearches(userId);
  let searchesRemoved = 0;
  let searchesKept = 0;
  for (const search of existingSearches) {
    const duplicatesFavorite = favorites.some(
      (favorite) =>
        search.cardId === favorite.cardId &&
        (search.printSlug ?? "") === favorite.printSlug &&
        (search.gradeCompany ?? "").toUpperCase() === "PSA" &&
        search.grade === favorite.grade,
    );
    if (!duplicatesFavorite) {
      searchesKept += 1;
      continue;
    }
    const deleted = await deleteSavedSearch(userId, search.id);
    if (!deleted) {
      console.error(`Saved search "${search.name}" did not delete — left in place.`);
      searchesKept += 1;
      continue;
    }
    searchesRemoved += 1;
  }

  // 3. Alerts on, Discord DM channel (the favorites-alerts cron reads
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
        searchesRemoved,
        searchesKept,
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
