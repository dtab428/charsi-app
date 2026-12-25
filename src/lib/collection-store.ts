import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type CollectionKind = "raw" | "graded";

export type CollectionEntry = {
  id: string;
  cardId: string;
  kind: CollectionKind;
  company: string | null;
  grade: string | null;
  printing: string | null;
  wear: string | null;
  quantity: number;
  addedAt: number;
  /** The slab's cert number, for graded entries. Never blocks the add. */
  certNumber?: string | null;
  /** Max price in cents for a watch/favorite, set from Discord (/watch
   * <card> <max-price>). Null means no cap — the alerts cron only fires
   * for listings at or under this price when it is set. */
  maxPriceCents?: number | null;
  /**
   * Per-wishlist-copy alert toggles (Dec 25, ~02:46am — the wishlist
   * IS the watch; saved searches are gone). Absent means ON for both:
   * every favorite made before the toggles existed keeps alerting.
   * False means "don't tell me about this copy" — new listings
   * (notifyNew) or sales (notifySold) — while the copy stays on the
   * wishlist and the blue-dot "new" count still tracks it.
   */
  notifyNew?: boolean;
  notifySold?: boolean;
  /** Official slab photos resolved from the cert (PSA API; see slab.ts),
   *  cached here so the lookup runs once per cert, not on every load. */
  slabPhotos?: string[];
};

export type NewEntry = Omit<CollectionEntry, "id" | "addedAt">;

const MAX_ENTRIES = 2000;
const MAX_QUANTITY = 999;
export type Bucket = "collections" | "wishlists";
const queues = new Map<string, Promise<unknown>>();

export class FullError extends Error {}

function checked(userId: string): string {
  if (!/^[a-z0-9]{1,32}$/.test(userId)) throw new Error("bad user");
  return userId;
}

// A hosted copy keeps its lists in Upstash Redis (the Vercel Marketplace
// integration sets one of these pairs). Without it, a local copy writes
// .data and a hosted copy falls back to the temp folder, which does not
// survive a new server instance.
function redis(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "").trim().replace(/\/+$/, "");
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "").trim();
  return url.startsWith("https://") && token ? { url, token } : null;
}

async function command(config: { url: string; token: string }, args: string[]): Promise<unknown> {
  const response = await fetch(config.url, {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("store unavailable");
  const payload = (await response.json()) as { result?: unknown; error?: string };
  if (payload.error) throw new Error("store unavailable");
  return payload.result;
}

function fileFor(userId: string, bucket: Bucket): string {
  const root = process.env.VERCEL ? path.join(os.tmpdir(), "charsi") : path.join(process.cwd(), ".data");
  return path.join(root, bucket, `${checked(userId)}.json`);
}

async function read(userId: string, bucket: Bucket): Promise<CollectionEntry[]> {
  const config = redis();
  try {
    const raw = config ? await command(config, ["GET", `charsi:${bucket}:${checked(userId)}`]) : await fs.readFile(fileFor(userId, bucket), "utf8");
    if (typeof raw !== "string") return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CollectionEntry[]) : [];
  } catch {
    if (config) throw new Error("store unavailable");
    return [];
  }
}

async function write(userId: string, bucket: Bucket, entries: CollectionEntry[]): Promise<void> {
  const config = redis();
  if (config) {
    await command(config, ["SET", `charsi:${bucket}:${checked(userId)}`, JSON.stringify(entries)]);
    return;
  }
  const target = fileFor(userId, bucket);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(entries), { mode: 0o600 });
  await fs.rename(temp, target);
}

function serial<T>(userId: string, bucket: Bucket, task: () => Promise<T>): Promise<T> {
  const key = `${bucket}:${userId}`;
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
  queues.set(key, run);
  return run;
}

export function listCollection(userId: string, bucket: Bucket = "collections"): Promise<CollectionEntry[]> {
  return read(userId, bucket);
}

export function addToCollection(userId: string, entry: NewEntry, bucket: Bucket = "collections"): Promise<CollectionEntry[]> {
  return serial(userId, bucket, async () => {
    const entries = await read(userId, bucket);
    const match = entries.find(
      (current) =>
        current.cardId === entry.cardId &&
        current.kind === entry.kind &&
        current.company === entry.company &&
        current.grade === entry.grade &&
        (current.printing ?? null) === entry.printing &&
        // Two graded copies with different certs are different slabs.
        (current.certNumber ?? null) === (entry.certNumber ?? null) &&
        (current.kind === "raw" ? (current.wear ?? "NM") === (entry.wear ?? "NM") : true),
    );
    if (match) {
      match.quantity = Math.min(MAX_QUANTITY, match.quantity + entry.quantity);
      // A re-save carries the alert toggles the user just picked (card
      // page) — a merged copy keeps them instead of dropping them.
      if (typeof entry.notifyNew === "boolean") match.notifyNew = entry.notifyNew;
      if (typeof entry.notifySold === "boolean") match.notifySold = entry.notifySold;
    } else {
      if (entries.length >= MAX_ENTRIES) throw new FullError();
      entries.push({ ...entry, quantity: Math.min(MAX_QUANTITY, entry.quantity), id: crypto.randomUUID(), addedAt: Date.now() });
    }
    await write(userId, bucket, entries);
    return entries;
  });
}

export function setQuantity(userId: string, id: string, quantity: number, bucket: Bucket = "collections"): Promise<CollectionEntry[]> {
  return serial(userId, bucket, async () => {
    const entries = await read(userId, bucket);
    const entry = entries.find((current) => current.id === id);
    if (entry) entry.quantity = Math.max(1, Math.min(MAX_QUANTITY, quantity));
    await write(userId, bucket, entries);
    return entries;
  });
}

/**
 * Set the per-copy alert toggles on one wishlist entry (Dec 25,
 * ~02:46am — the wishlist is the only watch now). Absent flags keep
 * their current value; an entry that never had flags reads as both
 * on. Returns null when the entry is missing.
 */
export function setNotifyFlags(
  userId: string,
  id: string,
  flags: { notifyNew?: boolean; notifySold?: boolean },
  bucket: Bucket = "collections",
): Promise<CollectionEntry[] | null> {
  return serial(userId, bucket, async () => {
    const entries = await read(userId, bucket);
    const entry = entries.find((current) => current.id === id);
    if (!entry) return null;
    if (typeof flags.notifyNew === "boolean") entry.notifyNew = flags.notifyNew;
    if (typeof flags.notifySold === "boolean") entry.notifySold = flags.notifySold;
    await write(userId, bucket, entries);
    return entries;
  });
}

/**
 * Attach (or replace) a cert number and its resolved slab photos on one
 * graded entry. Used when a cert is added after the copy was saved.
 * Returns null when the entry is missing or not graded.
 */
export function setCert(
  userId: string,
  id: string,
  certNumber: string | null,
  slabPhotos: string[],
  bucket: Bucket = "collections",
): Promise<CollectionEntry[] | null> {
  return serial(userId, bucket, async () => {
    const entries = await read(userId, bucket);
    const entry = entries.find((current) => current.id === id);
    if (!entry || entry.kind !== "graded") return null;
    entry.certNumber = certNumber;
    entry.slabPhotos = slabPhotos;
    await write(userId, bucket, entries);
    return entries;
  });
}

export function removeFromCollection(userId: string, id: string, bucket: Bucket = "collections"): Promise<CollectionEntry[]> {
  return serial(userId, bucket, async () => {
    const entries = (await read(userId, bucket)).filter((current) => current.id !== id);
    await write(userId, bucket, entries);
    return entries;
  });
}

/**
 * Every user's entries in one bucket, for server-side jobs (cron alerts,
 * price refreshes) that work across users instead of one signed-in viewer.
 * With Redis it SCANs `charsi:<bucket>:*`; without it, it reads the local
 * files. On Vercel the local files do not persist across instances, so a
 * cron job effectively needs Redis configured. Capped at 500 users per call
 * so one cron run stays bounded.
 */
export async function listAllInBucket(bucket: Bucket): Promise<{ userId: string; entries: CollectionEntry[] }[]> {
  const config = redis();
  if (config) {
    const userIds: string[] = [];
    let cursor = "0";
    do {
      const result = (await command(config, ["SCAN", cursor, "MATCH", `charsi:${bucket}:*`, "COUNT", "100"])) as [string, string[]];
      cursor = result[0];
      for (const key of result[1]) {
        const userId = key.slice(`charsi:${bucket}:`.length);
        if (userId) userIds.push(userId);
      }
    } while (cursor !== "0" && userIds.length < 500);
    const out: { userId: string; entries: CollectionEntry[] }[] = [];
    for (const userId of userIds.slice(0, 500)) {
      try {
        out.push({ userId, entries: await read(userId, bucket) });
      } catch {
        // One unreadable list must not fail the whole job.
      }
    }
    return out;
  }
  const root = process.env.VERCEL ? path.join(os.tmpdir(), "charsi", bucket) : path.join(process.cwd(), ".data", bucket);
  let names: string[] = [];
  try {
    names = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: { userId: string; entries: CollectionEntry[] }[] = [];
  for (const name of names.filter((entry) => entry.endsWith(".json")).slice(0, 500)) {
    const userId = name.slice(0, -".json".length);
    try {
      out.push({ userId, entries: await read(userId, bucket) });
    } catch {
      // Skip one bad file; the rest still count.
    }
  }
  return out;
}
