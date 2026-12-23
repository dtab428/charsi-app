import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  API_KEY_PREFIX,
  authenticateApiKey,
  createApiKey,
  generateApiKeyValue,
  hashApiKey,
  hasApiKeyScope,
  isApiKeyScope,
  listApiKeys,
  parseApiKey,
  publicApiKey,
  revokeApiKey,
  type ApiKeyRow,
  type ApiKeyStore,
} from "./api-keys";

// Slice 16: API keys. The store is faked in memory — no test ever
// touches the database, and no real key value is ever asserted on.
function fakeStore(): { store: ApiKeyStore; rows: ApiKeyRow[] } {
  const rows: ApiKeyRow[] = [];
  let n = 0;
  const store: ApiKeyStore = {
    async findByHash(hash) {
      return rows.find((r) => r.keyHash === hash) ?? null;
    },
    async insert(row) {
      n += 1;
      const created: ApiKeyRow = {
        ...row,
        id: `key-${n}`,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: new Date().toISOString(),
      };
      rows.push(created);
      return created;
    },
    async list(sellerId) {
      return rows.filter((r) => r.sellerId === sellerId);
    },
    async revoke(id, sellerId) {
      const row = rows.find((r) => r.id === id && r.sellerId === sellerId && !r.revokedAt);
      if (!row) return false;
      row.revokedAt = new Date().toISOString();
      return true;
    },
    async touchLastUsed(id) {
      const row = rows.find((r) => r.id === id);
      if (row) row.lastUsedAt = new Date().toISOString();
    },
  };
  return { store, rows };
}

describe("hashApiKey / generateApiKeyValue", () => {
  it("hashes deterministically and never contains the key", () => {
    const { key, hash } = generateApiKeyValue();
    assert.equal(hashApiKey(key), hash);
    assert.equal(hash.includes(key), false);
    assert.equal(key.startsWith(API_KEY_PREFIX), true);
  });

  it("mints distinct keys with distinct hashes", () => {
    const a = generateApiKeyValue();
    const b = generateApiKeyValue();
    assert.notEqual(a.key, b.key);
    assert.notEqual(a.hash, b.hash);
    assert.equal(a.prefix.length, 12);
    assert.equal(a.key.startsWith(a.prefix), true);
  });
});

describe("parseApiKey", () => {
  it("reads Bearer and x-api-key, and nothing when absent", () => {
    assert.equal(parseApiKey(new Request("https://example.com", { headers: { authorization: "Bearer ck_abc" } })), "ck_abc");
    assert.equal(parseApiKey(new Request("https://example.com", { headers: { "x-api-key": "ck_xyz" } })), "ck_xyz");
    assert.equal(parseApiKey(new Request("https://example.com")), null);
    assert.equal(parseApiKey(new Request("https://example.com", { headers: { authorization: "Bearer " } })), null);
  });
});

describe("isApiKeyScope / hasApiKeyScope", () => {
  it("recognises only the three scopes", () => {
    assert.equal(isApiKeyScope("checkout:create"), true);
    assert.equal(isApiKeyScope("orders:read"), true);
    assert.equal(isApiKeyScope("listings:read"), true);
    assert.equal(isApiKeyScope("admin"), false);
    assert.equal(hasApiKeyScope({ keyId: "k", sellerId: "s", scopes: ["orders:read"] }, "orders:read"), true);
    assert.equal(hasApiKeyScope({ keyId: "k", sellerId: "s", scopes: ["orders:read"] }, "checkout:create"), false);
  });
});

describe("createApiKey / authenticateApiKey / revokeApiKey", () => {
  it("creates a key shown once, authenticates it, and stores only the hash", async () => {
    const { store, rows } = fakeStore();
    const { row, key } = await createApiKey("seller-1", "My storefront", ["checkout:create"], store);
    assert.equal(key.startsWith(API_KEY_PREFIX), true);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].keyHash, hashApiKey(key));
    assert.equal("key" in row, false);
    const auth = await authenticateApiKey(key, store);
    assert.deepEqual(auth, { keyId: row.id, sellerId: "seller-1", scopes: ["checkout:create"] });
    // Last-used is stamped on a successful auth.
    assert.notEqual(rows[0].lastUsedAt, null);
  });

  it("drops unknown scopes and defaults to all scopes when none are given", async () => {
    const { store } = fakeStore();
    const { row } = await createApiKey("seller-1", "Wide", ["orders:read", "admin"], store);
    assert.deepEqual(row.scopes, ["orders:read"]);
    const wide = await createApiKey("seller-1", "All", [], store);
    assert.deepEqual(wide.row.scopes, ["checkout:create", "orders:read", "listings:read"]);
  });

  it("rejects an empty name", async () => {
    const { store } = fakeStore();
    await assert.rejects(() => createApiKey("seller-1", "   ", [], store), /Give the key a name/);
  });

  it("unknown, wrong-prefix, and revoked keys all fail closed", async () => {
    const { store } = fakeStore();
    const { key, row } = await createApiKey("seller-1", "One", [], store);
    assert.equal(await authenticateApiKey("ck_0000000000000000000000000000000000000000", store), null);
    assert.equal(await authenticateApiKey("not-a-charsi-key", store), null);
    assert.equal(await revokeApiKey(row.id, "seller-1", store), true);
    assert.equal(await authenticateApiKey(key, store), null);
    // Revoking again, or as another seller, is a no-op.
    assert.equal(await revokeApiKey(row.id, "seller-1", store), false);
    assert.equal(await revokeApiKey(row.id, "seller-2", store), false);
  });

  it("lists a seller's keys without hashes, and only theirs", async () => {
    const { store } = fakeStore();
    await createApiKey("seller-1", "A", [], store);
    await createApiKey("seller-2", "B", [], store);
    const listed = await listApiKeys("seller-1", store);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, "A");
    assert.equal("keyHash" in listed[0], false);
    assert.deepEqual(publicApiKey(listed[0] as unknown as ApiKeyRow), listed[0]);
  });
});
