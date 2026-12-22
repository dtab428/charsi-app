import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addFavorite,
  alertsStatusLine,
  applyAlertsSetting,
  detectFavoriteIntent,
  favoriteEntryFor,
  favoriteEntryLabel,
  favoriteLabel,
  gradeFromQuery,
  listFavorites,
  parseAlertsSetting,
  parseMaxPrice,
  removeFavorite,
  watchCard,
  type AlertStore,
  type WatchStore,
} from "./discord-watch";
import type { CollectionEntry, NewEntry } from "./collection-store";
import type { AlertSettings } from "./favorites-store";

// Slice 5: /watch, /unwatch, /alerts, /help, /favorite wishlist sync.
// Store tests use in-memory fakes — nothing here touches Redis, Neon,
// or Discord live.

function memoryStore(): { store: WatchStore; entries: () => CollectionEntry[] } {
  let entries: CollectionEntry[] = [];
  let seq = 0;
  return {
    store: {
      list: async () => [...entries],
      add: async (_userId, entry: NewEntry) => {
        const match = entries.find(
          (current) =>
            current.cardId === entry.cardId &&
            current.kind === entry.kind &&
            current.company === entry.company &&
            current.grade === entry.grade &&
            (current.printing ?? null) === (entry.printing ?? null) &&
            (current.certNumber ?? null) === (entry.certNumber ?? null),
        );
        if (match) {
          match.quantity = Math.min(999, match.quantity + entry.quantity);
          if (entry.maxPriceCents !== undefined) match.maxPriceCents = entry.maxPriceCents;
        } else {
          entries.push({ ...entry, quantity: entry.quantity, id: `entry-${++seq}`, addedAt: seq });
        }
        return [...entries];
      },
      remove: async (_userId, id: string) => {
        entries = entries.filter((entry) => entry.id !== id);
        return [...entries];
      },
    },
    entries: () => entries,
  };
}

function memoryAlerts(initial: AlertSettings | null = null): { store: AlertStore; current: () => AlertSettings | null } {
  let settings = initial;
  return {
    store: {
      get: async () => settings,
      ensureEnabled: async () => {
        settings = settings ? { ...settings, enabled: true } : { email: null, enabled: true, channel: "discord" };
        return settings;
      },
      set: async (_userId, input) => {
        settings = { email: settings?.email ?? null, enabled: input.enabled, channel: input.channel };
        return settings;
      },
    },
    current: () => settings,
  };
}

const USER = "123456789012345678";

describe("parseMaxPrice", () => {
  it("parses dollars, cents, and $-prefixed values into cents", () => {
    assert.deepEqual(parseMaxPrice("$1,200"), { cents: 120000, error: null });
    assert.deepEqual(parseMaxPrice("1200.50"), { cents: 120050, error: null });
    assert.deepEqual(parseMaxPrice("8"), { cents: 800, error: null });
    assert.deepEqual(parseMaxPrice(undefined), { cents: null, error: null });
    assert.deepEqual(parseMaxPrice(""), { cents: null, error: null });
  });

  it("rejects non-prices, zero, negatives, and absurd caps", () => {
    for (const bad of ["cheap", "0", "-5", "$0", "1,00.00.00", "1000000", "12.345"]) {
      assert.equal(parseMaxPrice(bad).error, "Max price looks like '$1,200' or '1200.50'.", bad);
    }
  });
});

describe("detectFavoriteIntent", () => {
  it("detects favorite, watch, and add-to-wishlist", () => {
    assert.deepEqual(detectFavoriteIntent("favorite Karen's Umbreon PSA 8"), { action: "favorite", cardQuery: "Karen's Umbreon PSA 8" });
    assert.deepEqual(detectFavoriteIntent("watch Rayquaza ex 039"), { action: "watch", cardQuery: "Rayquaza ex 039" });
    assert.deepEqual(detectFavoriteIntent("add Karen's Umbreon to my wishlist"), { action: "favorite", cardQuery: "Karen's Umbreon" });
    assert.deepEqual(detectFavoriteIntent("please favorite Espeon"), { action: "favorite", cardQuery: "Espeon" });
    assert.deepEqual(detectFavoriteIntent("favourite Charizard"), { action: "favorite", cardQuery: "Charizard" });
  });

  it("does not fire on questions about favorites or a bare verb", () => {
    assert.equal(detectFavoriteIntent("is this a favorite among collectors?"), null);
    assert.equal(detectFavoriteIntent("what's your favorite card?"), null);
    assert.equal(detectFavoriteIntent("favorite"), null);
    assert.equal(detectFavoriteIntent("watch"), null);
    assert.equal(detectFavoriteIntent("add to my wishlist"), null);
    assert.equal(detectFavoriteIntent("how much is Karen's Umbreon worth?"), null);
  });
});

describe("gradeFromQuery", () => {
  it("takes the grade from the text when the option is blank, and the option wins", () => {
    assert.deepEqual(gradeFromQuery("Karen's Umbreon psa 8", null), { company: "PSA", grade: "8" });
    assert.deepEqual(gradeFromQuery("Karen's Umbreon psa 8", { company: "BGS", grade: "9" }), { company: "BGS", grade: "9" });
    assert.equal(gradeFromQuery("Karen's Umbreon", null), null);
  });
});

describe("favoriteEntryFor", () => {
  it("stores a bare favorite as raw and a graded one as graded", () => {
    assert.deepEqual(favoriteEntryFor("vs1-091", null, null), {
      cardId: "vs1-091",
      kind: "raw",
      company: null,
      grade: null,
      printing: null,
      wear: null,
      quantity: 1,
      maxPriceCents: null,
    });
    const graded = favoriteEntryFor("vs1-091", { company: "PSA", grade: "8" }, 120000);
    assert.equal(graded.kind, "graded");
    assert.equal(graded.company, "PSA");
    assert.equal(graded.grade, "8");
    assert.equal(graded.maxPriceCents, 120000);
  });
});

describe("addFavorite / removeFavorite round-trip", () => {
  it("adds a bare favorite, reports already on a repeat, and removes it", async () => {
    const { store, entries } = memoryStore();
    const first = await addFavorite(store, USER, "vs1-091", null, null);
    assert.equal(first.added, true);
    assert.equal(first.already, false);
    assert.equal(entries().length, 1);
    const second = await addFavorite(store, USER, "vs1-091", null, null);
    assert.equal(second.already, true);
    assert.equal(entries().length, 1);
    assert.equal(await removeFavorite(store, USER, "vs1-091", null), true);
    assert.equal(entries().length, 0);
    assert.equal(await removeFavorite(store, USER, "vs1-091", null), false);
  });

  it("keeps a grade-scoped favorite separate from the bare one", async () => {
    const { store, entries } = memoryStore();
    await addFavorite(store, USER, "vs1-091", null, null);
    await addFavorite(store, USER, "vs1-091", { company: "PSA", grade: "8" }, null);
    await addFavorite(store, USER, "vs1-091", { company: "PSA", grade: "9" }, null);
    assert.equal(entries().length, 3);
    assert.equal(await removeFavorite(store, USER, "vs1-091", { company: "PSA", grade: "8" }), true);
    assert.equal(entries().length, 2);
    assert.equal(await removeFavorite(store, USER, "vs1-091", { company: "PSA", grade: "8" }), false);
  });

  it("re-watching with a different max price replaces the old cap", async () => {
    const { store, entries } = memoryStore();
    await addFavorite(store, USER, "vs1-091", null, 100000);
    const again = await addFavorite(store, USER, "vs1-091", null, 50000);
    assert.equal(again.added, true);
    assert.equal(again.already, false);
    assert.equal(entries().length, 1);
    assert.equal(entries()[0]?.maxPriceCents, 50000);
  });

  it("lists newest first", async () => {
    const { store } = memoryStore();
    await addFavorite(store, USER, "vs1-091", null, null);
    await addFavorite(store, USER, "base1-4", null, null);
    const listed = await listFavorites(store, USER);
    assert.deepEqual(
      listed.map((entry) => entry.cardId),
      ["base1-4", "vs1-091"],
    );
  });
});

describe("watchCard", () => {
  it("favorites and turns alerts on", async () => {
    const { store } = memoryStore();
    const alerts = memoryAlerts(null);
    const watched = await watchCard(store, alerts.store, USER, { id: "vs1-091", name: "Karen's Umbreon", setName: "VS", number: "091", rarity: "Holo", image: null, url: "/card/vs1-091", ebayUrl: "" }, null, null);
    assert.equal(watched.already, false);
    assert.equal(watched.alertsOn, true);
    assert.equal(alerts.current()?.channel, "discord");
  });

  it("still saves the watch when alerts cannot be turned on", async () => {
    const { store, entries } = memoryStore();
    const broken: AlertStore = {
      get: async () => null,
      ensureEnabled: async () => null,
      set: async () => null,
    };
    const watched = await watchCard(store, broken, USER, { id: "vs1-091", name: "Karen's Umbreon", setName: "VS", number: "091", rarity: "Holo", image: null, url: "/card/vs1-091", ebayUrl: "" }, null, null);
    assert.equal(watched.alertsOn, false);
    assert.equal(entries().length, 1);
  });
});

describe("favoriteLabel / favoriteEntryLabel", () => {
  it("names the card, grade, and cap in one line", () => {
    assert.equal(favoriteLabel("Karen's Umbreon", null, null), "Karen's Umbreon");
    assert.equal(favoriteLabel("Karen's Umbreon", { company: "PSA", grade: "8" }, null), "Karen's Umbreon · PSA 8");
    assert.equal(favoriteLabel("Karen's Umbreon", { company: "PSA", grade: "8" }, 120000), "Karen's Umbreon · PSA 8 · under $1,200");
    assert.equal(favoriteLabel("Karen's Umbreon", "raw", null), "Karen's Umbreon · raw");
  });

  it("labels a wishlist entry, falling back to the id for an unknown card", () => {
    const entry: CollectionEntry = {
      id: "e1",
      cardId: "vs1-091",
      kind: "graded",
      company: "PSA",
      grade: "8",
      printing: null,
      wear: null,
      quantity: 1,
      addedAt: 0,
      maxPriceCents: 50000,
    };
    assert.equal(favoriteEntryLabel(entry, "Karen's Umbreon"), "Karen's Umbreon · PSA 8 · under $500");
    assert.equal(favoriteEntryLabel(entry, null), "vs1-091 · PSA 8 · under $500");
  });
});

describe("parseAlertsSetting", () => {
  it("accepts off, on, and the three channels", () => {
    assert.equal(parseAlertsSetting("off"), "off");
    assert.equal(parseAlertsSetting("on"), "on");
    assert.equal(parseAlertsSetting("email"), "email");
    assert.equal(parseAlertsSetting("discord"), "discord");
    assert.equal(parseAlertsSetting("both"), "both");
    assert.equal(parseAlertsSetting("Discord"), "discord");
    assert.equal(parseAlertsSetting("sms"), null);
    assert.equal(parseAlertsSetting(undefined), null);
  });
});

describe("applyAlertsSetting", () => {
  it("off with nothing saved reports off without creating a row", async () => {
    const alerts = memoryAlerts(null);
    const result = await applyAlertsSetting(alerts.store, USER, "off");
    assert.equal(result.ok, true);
    assert.equal(alerts.current(), null);
  });

  it("on with nothing saved creates a Discord row", async () => {
    const alerts = memoryAlerts(null);
    const result = await applyAlertsSetting(alerts.store, USER, "on");
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.created, true);
    assert.equal(alerts.current()?.channel, "discord");
    assert.equal(alerts.current()?.enabled, true);
  });

  it("a channel switch turns alerts on and keeps the email", async () => {
    const alerts = memoryAlerts({ email: "dan@example.com", enabled: false, channel: "email" });
    const result = await applyAlertsSetting(alerts.store, USER, "both");
    assert.equal(result.ok, true);
    assert.equal(alerts.current()?.channel, "both");
    assert.equal(alerts.current()?.enabled, true);
    assert.equal(alerts.current()?.email, "dan@example.com");
  });

  it("email with no address on file warns that it has nowhere to go", async () => {
    const alerts = memoryAlerts(null);
    const result = await applyAlertsSetting(alerts.store, USER, "email");
    assert.equal(result.ok, true);
    assert.match(result.ok && result.note ? result.note : "", /no email saved/);
  });

  it("a save failure reports the migration instead of pretending it saved", async () => {
    const broken: AlertStore = {
      get: async () => null,
      ensureEnabled: async () => null,
      set: async () => null,
    };
    const result = await applyAlertsSetting(broken, USER, "discord");
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /migration 014/);
  });
});

describe("alertsStatusLine", () => {
  it("covers no row, off, email without an address, discord, and both", () => {
    assert.match(alertsStatusLine(null), /don't have listing alerts set up yet/);
    assert.match(alertsStatusLine({ email: null, enabled: false, channel: "discord" }), /alerts are off/);
    assert.match(alertsStatusLine({ email: null, enabled: true, channel: "email" }), /no email saved/);
    assert.match(alertsStatusLine({ email: null, enabled: true, channel: "discord" }), /as DMs from me/);
    assert.match(alertsStatusLine({ email: "dan@example.com", enabled: true, channel: "both" }), /dan@example.com/);
  });
});
