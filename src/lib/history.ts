import fs from "node:fs/promises";
import path from "node:path";
import type { PriceQuote } from "./types";

export type Snapshot = {
  d: string;
  v: Record<string, { market: number | null; low: number | null }>;
  cm: { avg1: number | null; avg7: number | null; avg30: number | null; trend: number | null } | null;
  // Cardmarket's "-holo" averages are the REVERSE holo prices (see
  // saleAverages in facts.ts). Snapshots saved before this field existed
  // carry no cmHolo; readers treat a missing cmHolo as null, so the
  // reverse-holo chart simply has no saved points until new snapshots
  // accumulate — the old plain-finish history stays valid for the
  // normal/holo variants and is never shown for reverse holo again.
  cmHolo: { avg1: number | null; avg7: number | null; avg30: number | null; trend: number | null } | null;
};

const DIR = path.join(process.cwd(), ".data", "history");
const MAX_DAYS = 1200;
const ID = /^[a-z0-9][a-z0-9-]{1,48}$/i;
const queues = new Map<string, Promise<unknown>>();

function fileFor(id: string): string {
  if (!ID.test(id)) throw new Error("bad id");
  return path.join(DIR, `${id}.json`);
}

export async function readHistory(id: string): Promise<Snapshot[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(fileFor(id), "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as Snapshot[]) : [];
  } catch {
    return [];
  }
}

function cmAverages(sales: { avg1: number | null; avg7: number | null; avg30: number | null; trend: number | null } | null) {
  return sales ? { avg1: sales.avg1, avg7: sales.avg7, avg30: sales.avg30, trend: sales.trend } : null;
}

export function snapshotOf(quote: PriceQuote, day: string): Snapshot | null {
  const v: Snapshot["v"] = {};
  for (const variant of quote.variants) {
    if (variant.market != null || variant.low != null) v[variant.key] = { market: variant.market, low: variant.low };
  }
  const cm = quote.cardmarket ? cmAverages(quote.cardmarket) : null;
  const cmHolo = quote.cardmarket?.holo ? cmAverages(quote.cardmarket.holo) : null;
  if (Object.keys(v).length === 0 && !cm && !cmHolo) return null;
  return { d: day, v, cm, cmHolo };
}

export function recordSnapshots(quotes: Record<string, PriceQuote | null>): void {
  const day = new Date().toISOString().slice(0, 10);
  for (const [id, quote] of Object.entries(quotes)) {
    if (!quote || !ID.test(id)) continue;
    const snap = snapshotOf(quote, day);
    if (!snap) continue;
    const run = (queues.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const rows = await readHistory(id);
        const last = rows[rows.length - 1];
        if (last && last.d === day) rows[rows.length - 1] = snap;
        else rows.push(snap);
        await fs.mkdir(DIR, { recursive: true });
        const target = fileFor(id);
        const temp = `${target}.${process.pid}.tmp`;
        await fs.writeFile(temp, JSON.stringify(rows.slice(-MAX_DAYS)));
        await fs.rename(temp, target);
      })
      .catch(() => undefined);
    queues.set(id, run);
  }
}
