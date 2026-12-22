import {
  addToCollection,
  listCollection,
  removeFromCollection,
  type CollectionEntry,
  type NewEntry,
} from "./collection-store";
import {
  ensureAlertsEnabled,
  getAlertSettings,
  setAlertsForDiscord,
  type AlertChannel,
  type AlertSettings,
} from "./favorites-store";
import { parseGradeAsk } from "./discord-commands";
import { money } from "./format";
import type { GradeAsk } from "./listing-match";
import type { CardSummary } from "./discord-commands";

/**
 * Slice 5 command logic: /watch, /unwatch, /favorite, /unfavorite,
 * /favorites, /alerts, and the /ask favorite-intent shortcut. Server-
 * only: the interactions route calls these — no Discord type appears
 * here, and no card logic lives in the transport layer.
 *
 * One store, two surfaces (spec §10): a Discord favorite IS a Charsi
 * wishlist entry. The wishlist bucket holds CollectionEntry rows; a
 * bare favorite is a raw entry (no grade, watches every grade) and a
 * grade-scoped favorite is a graded entry (company + grade), so the
 * favorites cron and DM alerts only fire for listings at that grade.
 * /watch is favorite + alerts on. Everything here reads or writes the
 * caller's own wishlist and alerts only — the route passes the
 * interaction's user id, never anyone else's.
 */

/** The four watch-family commands, which share one handler and one disambiguation button shape. */
export type WatchAction = "watch" | "favorite" | "unwatch" | "unfavorite";

/** The wishlist store, behind an interface so tests can inject an in-memory fake. */
export type WatchStore = {
  list: (userId: string) => Promise<CollectionEntry[]>;
  add: (userId: string, entry: NewEntry) => Promise<CollectionEntry[]>;
  remove: (userId: string, id: string) => Promise<CollectionEntry[]>;
};

export const defaultWatchStore: WatchStore = {
  list: (userId) => listCollection(userId, "wishlists"),
  add: (userId, entry) => addToCollection(userId, entry, "wishlists"),
  remove: (userId, id) => removeFromCollection(userId, id, "wishlists"),
};

/** The alert-settings store, behind an interface so tests can inject a fake. */
export type AlertStore = {
  get: (userId: string) => Promise<AlertSettings | null>;
  ensureEnabled: (userId: string) => Promise<AlertSettings | null>;
  set: (userId: string, input: { enabled: boolean; channel: AlertChannel }) => Promise<AlertSettings | null>;
};

export const defaultAlertStore: AlertStore = {
  get: (userId) => getAlertSettings(userId),
  ensureEnabled: (userId) => ensureAlertsEnabled(userId),
  set: (userId, input) => setAlertsForDiscord(userId, input),
};

/**
 * Parse a /watch max-price option like "$1,200", "1200", or "1200.50"
 * into cents. Null for an empty option (no cap). A non-numeric value,
 * zero, a negative, or anything over $999,999.99 is an error — the
 * caller shows the message instead of saving a cap that means nothing.
 */
export function parseMaxPrice(value: string | undefined): { cents: number | null; error: string | null } {
  if (value === undefined) return { cents: null, error: null };
  const cleaned = value.trim().replace(/^\$/, "").replace(/,/g, "");
  if (cleaned === "") return { cents: null, error: null };
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    return { cents: null, error: "Max price looks like '$1,200' or '1200.50'." };
  }
  const cents = Math.round(Number(cleaned) * 100);
  if (!Number.isFinite(cents) || cents <= 0 || cents > 99_999_999) {
    return { cents: null, error: "Max price looks like '$1,200' or '1200.50'." };
  }
  return { cents, error: null };
}

/** A wishlist entry for one favorite: raw (bare) or graded (grade-scoped). Discord favorites never scope by print — printing '' watches every print of the card, and the grade is the scope. */
export function favoriteEntryFor(cardId: string, grade: GradeAsk | "raw" | null, maxPriceCents: number | null): NewEntry {
  if (grade && grade !== "raw") {
    return {
      cardId,
      kind: "graded",
      company: grade.company,
      grade: grade.grade,
      printing: null,
      wear: null,
      quantity: 1,
      maxPriceCents,
    };
  }
  return { cardId, kind: "raw", company: null, grade: null, printing: null, wear: null, quantity: 1, maxPriceCents };
}

function sameFavorite(entry: CollectionEntry, cardId: string, grade: GradeAsk | "raw" | null): boolean {
  if (entry.cardId !== cardId) return false;
  if (grade && grade !== "raw") {
    return entry.kind === "graded" && (entry.company ?? "").toUpperCase() === grade.company.toUpperCase() && entry.grade === grade.grade;
  }
  return entry.kind === "raw";
}

export type AddFavoriteResult = { added: boolean; already: boolean; entry: CollectionEntry | null };

/**
 * Add a favorite to the caller's wishlist. An identical favorite
 * (same card + grade) is a no-op that reports already:true — the
 * caller says so instead of double-adding. Re-watching with a
 * different max price replaces the old cap, so the cap the user just
 * typed is the one that sticks.
 */
export async function addFavorite(
  store: WatchStore,
  userId: string,
  cardId: string,
  grade: GradeAsk | "raw" | null,
  maxPriceCents: number | null,
): Promise<AddFavoriteResult> {
  const entries = await store.list(userId);
  const existing = entries.find((entry) => sameFavorite(entry, cardId, grade));
  if (existing) {
    const existingCap = typeof existing.maxPriceCents === "number" ? existing.maxPriceCents : null;
    if (existingCap === maxPriceCents) return { added: false, already: true, entry: existing };
    await store.remove(userId, existing.id);
    const after = await store.add(userId, favoriteEntryFor(cardId, grade, maxPriceCents));
    const added = after.find((entry) => sameFavorite(entry, cardId, grade)) ?? null;
    return { added: true, already: false, entry: added };
  }
  const after = await store.add(userId, favoriteEntryFor(cardId, grade, maxPriceCents));
  const added = after.find((entry) => sameFavorite(entry, cardId, grade)) ?? null;
  return { added: true, already: false, entry: added };
}

/** Remove a favorite from the caller's wishlist. False when it was not there. */
export async function removeFavorite(
  store: WatchStore,
  userId: string,
  cardId: string,
  grade: GradeAsk | "raw" | null,
): Promise<boolean> {
  const entries = await store.list(userId);
  const existing = entries.find((entry) => sameFavorite(entry, cardId, grade));
  if (!existing) return false;
  await store.remove(userId, existing.id);
  return true;
}

/** The caller's wishlist entries, newest first. */
export async function listFavorites(store: WatchStore, userId: string): Promise<CollectionEntry[]> {
  const entries = await store.list(userId);
  return [...entries].sort((a, b) => b.addedAt - a.addedAt);
}

/**
 * Pure: one favorite in words — card name, grade when scoped, max
 * price when capped. Used by /watch and /favorite confirmations and
 * by /favorites, so the three agree on the wording.
 */
export function favoriteLabel(cardName: string, grade: GradeAsk | "raw" | null, maxPriceCents: number | null): string {
  const parts = [cardName];
  if (grade && grade !== "raw") parts.push(`${grade.company} ${grade.grade}`);
  if (grade === "raw") parts.push("raw");
  if (maxPriceCents != null) parts.push(`under ${money(maxPriceCents / 100, "USD")}`);
  return parts.join(" · ");
}

/** Pure: a wishlist entry in words, for /favorites. Unknown cards fall back to the id so the row still shows. */
export function favoriteEntryLabel(entry: CollectionEntry, cardName: string | null): string {
  const grade: GradeAsk | "raw" | null =
    entry.kind === "graded" && entry.company && entry.grade ? { company: entry.company, grade: entry.grade } : null;
  const cap = typeof entry.maxPriceCents === "number" ? entry.maxPriceCents : null;
  return favoriteLabel(cardName ?? entry.cardId, grade, cap);
}

/**
 * Pure: the /alerts setting a user typed — off, on, or a channel
 * (email / discord / both). Anything else is null and the caller
 * shows the usage instead of saving a channel that means nothing.
 */
export type AlertsSetting = "off" | "on" | AlertChannel;

export function parseAlertsSetting(value: string | undefined): AlertsSetting | null {
  if (value === undefined) return null;
  const setting = value.trim().toLowerCase();
  if (setting === "off" || setting === "on" || setting === "email" || setting === "discord" || setting === "both") return setting;
  return null;
}

export type ApplyAlertsResult =
  | { ok: true; settings: AlertSettings; created: boolean; note: string | null }
  | { ok: false; error: string };

/**
 * Apply an /alerts setting for the caller. "off" turns alerts off
 * (needs a row already — with nothing saved there is nothing to turn
 * off). "on" turns them back on, keeping the channel. A channel
 * turns them on and switches where alerts go. A fresh row is created
 * on the Discord channel when the user has nothing saved yet, so a
 * Discord-only user can turn alerts on without an email on file.
 * Returns ok:false when the row could not be saved (migration 014
 * not applied yet) — the caller says so instead of pretending it saved.
 */
export async function applyAlertsSetting(store: AlertStore, userId: string, setting: AlertsSetting): Promise<ApplyAlertsResult> {
  const existing = await store.get(userId);
  if (setting === "off") {
    if (!existing) return { ok: true, settings: { email: null, enabled: false, channel: "email" }, created: false, note: null };
    if (!existing.enabled) return { ok: true, settings: existing, created: false, note: null };
    const saved = await store.set(userId, { enabled: false, channel: existing.channel });
    if (!saved) return { ok: false, error: "I couldn't save that yet — the alerts table still needs migration 014. Ask Dan to paste it into Neon, then try again." };
    return { ok: true, settings: saved, created: false, note: null };
  }
  if (setting === "on") {
    if (existing?.enabled) return { ok: true, settings: existing, created: false, note: null };
    const saved = await store.ensureEnabled(userId);
    if (!saved) return { ok: false, error: "I couldn't save that yet — the alerts table still needs migration 014. Ask Dan to paste it into Neon, then try again." };
    return { ok: true, settings: saved, created: !existing, note: null };
  }
  const saved = await store.set(userId, { enabled: true, channel: setting });
  if (!saved) return { ok: false, error: "I couldn't save that yet — the alerts table still needs migration 014. Ask Dan to paste it into Neon, then try again." };
  const note =
    setting === "email" && !saved.email
      ? "You have no email saved on Charsi, so email alerts have nowhere to go until you add one on your account page — DMs are off for this setting."
      : null;
  return { ok: true, settings: saved, created: !existing, note };
}

/**
 * Pure: the /alerts status line for a user — on/off, channel, and
 * where the alerts actually land. A null settings row means nothing
 * saved yet. The email is the caller's own, and /alerts answers
 * ephemerally, so it never shows in the channel.
 */
export function alertsStatusLine(settings: AlertSettings | null): string {
  if (!settings) {
    return "You don't have listing alerts set up yet. Use /alerts discord to get DMs when a fresh listing appears for a card on your wishlist, or /alerts email once you've saved an email on your Charsi account page.";
  }
  if (!settings.enabled) {
    return "Listing alerts are off. Use /alerts on to turn them back on, or /alerts discord to get them as DMs.";
  }
  const channelLine =
    settings.channel === "email"
      ? settings.email
        ? `by email to ${settings.email}`
        : "by email — but you have no email saved on Charsi, so add one on your account page or switch to /alerts discord"
      : settings.channel === "discord"
        ? "as DMs from me"
        : settings.email
          ? `as DMs from me and by email to ${settings.email}`
          : "as DMs from me (email too, once you save one on your account page)";
  return `Listing alerts are on, ${channelLine}. Use /alerts off to stop them, or /alerts email, /alerts discord, or /alerts both to change where they go.`;
}

/**
 * Pure: detect a favorite intent in a free-text /ask question (spec
 * §10 middle step) — "favorite X", "watch X", "add X to my wishlist"
 * — and pull the card query out of it. Only an unambiguous leading
 * verb counts: "is this a favorite among collectors?" is a question,
 * not an intent, and a bare "favorite" with no card after it is not
 * one either. The grade rides in the card query ("favorite Karen's
 * Umbreon PSA 8") and the caller parses it the same way /lastsold
 * does. Returns null when the question is not a favorite intent.
 */
export type FavoriteIntent = { action: "favorite" | "watch"; cardQuery: string };

export function detectFavoriteIntent(question: string): FavoriteIntent | null {
  const text = question.trim().replace(/^(please\s+)/i, "");
  const addMatch = /^add\s+(.+?)\s+to\s+my\s+wishlist\.?\s*$/i.exec(text);
  if (addMatch) {
    const cardQuery = (addMatch[1] ?? "").trim();
    if (!cardQuery) return null;
    return { action: "favorite", cardQuery };
  }
  const verbMatch = /^(favorite|favourite|watch)\s+(.+?)\s*$/i.exec(text);
  if (verbMatch) {
    const action = (verbMatch[1] ?? "").toLowerCase() === "watch" ? "watch" : "favorite";
    const cardQuery = (verbMatch[2] ?? "").trim();
    if (!cardQuery) return null;
    return { action, cardQuery };
  }
  return null;
}

/**
 * The grade typed in a card query ("Karen's Umbreon psa 8"), the same
 * discarded-grade fix /lastsold and /price have: the option wins when
 * both name a grade, the text wins when only it does.
 */
export function gradeFromQuery(query: string, option: GradeAsk | "raw" | null): GradeAsk | "raw" | null {
  return option ?? parseGradeAsk(query);
}

/**
 * Run a /watch for an already-resolved card: favorite it (grade- and
 * price-scoped when given) and make sure the caller's alerts are on.
 * The alerts step never fails the watch — when the row cannot be
 * saved yet (migration 014 not applied), the favorite still lands
 * and the reply says alerts could not be turned on.
 */
export async function watchCard(
  store: WatchStore,
  alertStore: AlertStore,
  userId: string,
  card: CardSummary,
  grade: GradeAsk | "raw" | null,
  maxPriceCents: number | null,
): Promise<{ label: string; already: boolean; alertsOn: boolean }> {
  const added = await addFavorite(store, userId, card.id, grade, maxPriceCents);
  const label = favoriteLabel(card.name, grade, maxPriceCents);
  const alerts = await alertStore.ensureEnabled(userId).catch(() => null);
  return { label, already: added.already, alertsOn: alerts?.enabled === true };
}

/** Run a /favorite for an already-resolved card: favorite it, alerts untouched. */
export async function favoriteCard(
  store: WatchStore,
  userId: string,
  card: CardSummary,
  grade: GradeAsk | "raw" | null,
): Promise<{ label: string; already: boolean }> {
  const added = await addFavorite(store, userId, card.id, grade, null);
  return { label: favoriteLabel(card.name, grade, null), already: added.already };
}

/**
 * Pure: the confirmation for a watch — shared by /watch and the /ask
 * favorite intent, so both word it the same way.
 */
export function watchConfirmation(label: string, cardName: string, already: boolean, alertsOn: boolean): string {
  const alertsLine = alertsOn
    ? "Your alerts are on — you'll get a DM when a fresh listing appears."
    : "I couldn't turn your alerts on yet — the alerts table still needs migration 014. The watch is saved; ask Dan to paste it into Neon, then run /alerts discord.";
  if (already) return `You're already watching ${label}. ${alertsLine} Stop it with /unwatch ${cardName}.`;
  return `Watching ${label} — you'll get a DM when a fresh listing appears. ${alertsLine} Stop it with /unwatch ${cardName}.`;
}

/** Pure: the confirmation for a favorite — shared by /favorite and the /ask favorite intent. */
export function favoriteConfirmation(label: string, cardName: string, already: boolean): string {
  if (already) return `${label} is already on your wishlist. Remove it with /unfavorite ${cardName}.`;
  return `Added ${label} to your wishlist. Remove it with /unfavorite ${cardName}.`;
}

/** Pure: the confirmation for an unwatch / unfavorite. */
export function removeConfirmation(label: string, cardName: string, removed: boolean, action: "unwatch" | "unfavorite"): string {
  if (!removed) return `${label} wasn't on your wishlist, so there's nothing to remove.`;
  if (action === "unwatch") return `Stopped watching ${label}.`;
  return `Removed ${label} from your wishlist.`;
}
