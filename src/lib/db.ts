import { Pool, type QueryResultRow } from "pg";

/**
 * The marketplace's database layer. Listings, offers and inquiries live in
 * Postgres when `DATABASE_URL` is set (Vercel Postgres / Neon). Until Dan
 * provisions it — Vercel dashboard → Storage → Neon, then connect it to the
 * charsi-app project — every marketplace write answers 503 with setup
 * instructions instead of silently losing data. Nothing in slice 1 writes
 * marketplace state to the local JSON store or to Upstash: orders must not
 * be losable the way a temp file on Vercel is.
 *
 * The connection string is read from the environment only. No credential
 * is ever pasted into code, logs or docs.
 */
export class DatabaseUnavailableError extends Error {
  constructor() {
    super(
      "Listings need a database. Set DATABASE_URL in Vercel (Storage → Neon integration, connect it to charsi-app) and apply db/migrations/001_marketplace.sql, then redeploy.",
    );
    this.name = "DatabaseUnavailableError";
  }
}

/**
 * True when a Postgres error means the setup for a newer feature isn't
 * there yet: missing table (42P01) or missing column (42703). Callers
 * use it to skip quietly until the migration is applied, the same way
 * the auction code treats a missing migration 008. DatabaseUnavailable
 * (no DATABASE_URL) is a different error and is NOT matched here.
 */
export function isDbNotSetupError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { code?: unknown }).code === "42P01" || (error as { code?: unknown }).code === "42703")
  );
}

/**
 * True when Postgres rejects an ON CONFLICT target: no unique or
 * exclusion constraint matches it (42P10). The cart checkout uses
 * this to fall back to the legacy single-order conflict on a
 * database where migration 054 hasn't been applied yet.
 */
export function isMissingUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "42P10";
}

export function dbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

let pool: Pool | null = null;

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new DatabaseUnavailableError();
  if (!pool) {
    // `pg` reads sslmode from the connection string, so a Neon URL with
    // ?sslmode=require negotiates TLS on its own. No extra config needed.
    //
    // Both timeouts are load-bearing for the Discord bot: on 2026-12-21
    // a /ask hung forever after its deferred ack, and the Vercel logs
    // showed only the pg SSL warning — the first query's connect had
    // no deadline at all. pg's defaults are 0 (wait forever) for both,
    // so without these a cold Neon free tier can stall any caller
    // indefinitely. 8s is generous for the indexed lookups this app
    // runs; the bot's own stage deadlines (5s) trip first anyway.
    pool = new Pool({
      connectionString,
      max: 5,
      connectionTimeoutMillis: 8_000,
      query_timeout: 8_000,
    });
    pool.on("error", () => {
      // A broken idle client is dropped; the next query opens a fresh one.
    });
  }
  return pool;
}

export async function dbQuery<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = await getPool().connect();
  try {
    const result = await client.query<T>(text, params as never[]);
    return result.rows;
  } finally {
    client.release();
  }
}

export async function dbOne<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await dbQuery<T>(text, params);
  return rows[0] ?? null;
}

/** Run work inside one transaction; rolls back on any failure. */
export async function dbTx<T>(work: (query: <R extends QueryResultRow>(text: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await work(async (text, params = []) => (await client.query(text, params as never[])).rows);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
