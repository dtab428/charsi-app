import { createHash, randomBytes } from "node:crypto";
import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Public API keys (slice 16, spec §16.3). One key per seller (their
 * Discord user id IS the seller id — no second account system), scoped
 * to what the public REST API may do on their behalf.
 *
 * Only the SHA-256 hash is stored. The key itself is shown once, at
 * creation, and never again — a read of the keys table cannot mint a
 * working key. Revocation is a timestamp so the audit trail survives.
 * Keys never appear in logs, URLs, or the embed script (buy.js needs
 * no key at all — it only reads the public listing summary).
 */

export const API_KEY_SCOPES = ["checkout:create", "orders:read", "listings:read"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_PREFIX = "ck_";

export type ApiKeyRow = {
  id: string;
  sellerId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
};

export type ApiKeyPublic = Omit<ApiKeyRow, "keyHash">;

export type ApiKeyAuth = {
  keyId: string;
  sellerId: string;
  scopes: string[];
};

/** Pure: the stored hash for a key value. */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/**
 * Pure: mint a key value. `ck_` + 40 hex chars (160 bits of entropy).
 * Returns the value, its display prefix, and its hash — the caller
 * stores the hash and shows the value exactly once.
 */
export function generateApiKeyValue(): { key: string; prefix: string; hash: string } {
  const key = `${API_KEY_PREFIX}${randomBytes(20).toString("hex")}`;
  return { key, prefix: key.slice(0, 12), hash: hashApiKey(key) };
}

/** Pure: pull a key value off a request — `Authorization: Bearer …` or `x-api-key`. */
export function parseApiKey(request: Request): string | null {
  const bearer = request.headers.get("authorization") ?? "";
  if (bearer.toLowerCase().startsWith("bearer ")) {
    const value = bearer.slice(7).trim();
    return value || null;
  }
  const header = request.headers.get("x-api-key")?.trim() ?? "";
  return header || null;
}

/** Pure: is this scope one the API recognises at all? */
export function isApiKeyScope(value: string): value is ApiKeyScope {
  return (API_KEY_SCOPES as readonly string[]).includes(value);
}

/** Pure: does this authenticated key carry the scope the route needs? */
export function hasApiKeyScope(auth: ApiKeyAuth, scope: ApiKeyScope): boolean {
  return auth.scopes.includes(scope);
}

export type ApiKeyStore = {
  findByHash(hash: string): Promise<ApiKeyRow | null>;
  insert(row: Omit<ApiKeyRow, "id" | "createdAt" | "revokedAt" | "lastUsedAt">): Promise<ApiKeyRow>;
  list(sellerId: string): Promise<ApiKeyRow[]>;
  revoke(id: string, sellerId: string): Promise<boolean>;
  touchLastUsed(id: string): Promise<void>;
};

const API_KEY_COLS = [
  "id",
  'seller_id AS "sellerId"',
  "name",
  'key_prefix AS "keyPrefix"',
  'key_hash AS "keyHash"',
  "scopes",
  'revoked_at AS "revokedAt"',
  'last_used_at AS "lastUsedAt"',
  'created_at AS "createdAt"',
].join(", ");

/** The Postgres store. A missing migration 024 reads as "no key" — never a throw into an auth check. */
export const pgApiKeyStore: ApiKeyStore = {
  async findByHash(hash) {
    try {
      return await dbOne<ApiKeyRow>(`SELECT ${API_KEY_COLS} FROM api_keys WHERE key_hash = $1`, [hash]);
    } catch (error) {
      if (isDbNotSetupError(error)) return null;
      throw error;
    }
  },
  async insert(row) {
    const created = await dbOne<ApiKeyRow>(
      `INSERT INTO api_keys (seller_id, name, key_prefix, key_hash, scopes)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${API_KEY_COLS}`,
      [row.sellerId, row.name, row.keyPrefix, row.keyHash, row.scopes],
    );
    if (!created) throw new Error("API key could not be created.");
    return created;
  },
  async list(sellerId) {
    try {
      return await dbQuery<ApiKeyRow>(`SELECT ${API_KEY_COLS} FROM api_keys WHERE seller_id = $1 ORDER BY created_at DESC`, [sellerId]);
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },
  async revoke(id, sellerId) {
    try {
      const rows = await dbQuery<{ id: string }>(
        `UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND seller_id = $2 AND revoked_at IS NULL RETURNING id`,
        [id, sellerId],
      );
      return rows.length > 0;
    } catch (error) {
      if (isDbNotSetupError(error)) return false;
      throw error;
    }
  },
  async touchLastUsed(id) {
    try {
      await dbQuery(`UPDATE api_keys SET last_used_at = now() WHERE id = $1`, [id]);
    } catch {
      // Best-effort only: a stale last-used timestamp never fails a request.
    }
  },
};

/** Strip the hash before a row leaves the server. */
export function publicApiKey(row: ApiKeyRow): ApiKeyPublic {
  return {
    id: row.id,
    sellerId: row.sellerId,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: row.scopes,
    revokedAt: row.revokedAt,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
  };
}

/**
 * Authenticate a key value. Returns null for a missing, unknown, or
 * revoked key — the route answers 401 either way, so a caller cannot
 * tell a revoked key from a made-up one. Updates last_used_at
 * best-effort (never awaits a failure into the request).
 */
export async function authenticateApiKey(key: string, store: ApiKeyStore = pgApiKeyStore): Promise<ApiKeyAuth | null> {
  if (!key.startsWith(API_KEY_PREFIX)) return null;
  const row = await store.findByHash(hashApiKey(key));
  if (!row || row.revokedAt) return null;
  void store.touchLastUsed(row.id).catch(() => undefined);
  return { keyId: row.id, sellerId: row.sellerId, scopes: row.scopes.filter(isApiKeyScope) };
}

/**
 * Create a key for a seller. The returned `key` is the ONLY time the
 * value exists in plain text — the caller shows it once and the store
 * keeps the hash. Scopes outside the known set are dropped; an empty
 * list after filtering means "all scopes".
 */
export async function createApiKey(
  sellerId: string,
  name: string,
  scopes: string[],
  store: ApiKeyStore = pgApiKeyStore,
): Promise<{ row: ApiKeyPublic; key: string }> {
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) throw new Error("Give the key a name.");
  const cleanScopes = scopes.filter(isApiKeyScope);
  const wanted = cleanScopes.length > 0 ? cleanScopes : [...API_KEY_SCOPES];
  const { key, prefix, hash } = generateApiKeyValue();
  const row = await store.insert({ sellerId, name: cleanName, keyPrefix: prefix, keyHash: hash, scopes: wanted });
  return { row: publicApiKey(row), key };
}

/** Revoke one of the seller's keys. False when it was already revoked, missing, or not theirs. */
export async function revokeApiKey(id: string, sellerId: string, store: ApiKeyStore = pgApiKeyStore): Promise<boolean> {
  return store.revoke(id, sellerId);
}

/** The seller's keys, newest first, hashes stripped. */
export async function listApiKeys(sellerId: string, store: ApiKeyStore = pgApiKeyStore): Promise<ApiKeyPublic[]> {
  const rows = await store.list(sellerId);
  return rows.map(publicApiKey);
}
