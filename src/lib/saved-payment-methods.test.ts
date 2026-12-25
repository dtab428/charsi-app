import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  getSavedPaymentMethod,
  listSavedPaymentMethods,
  paymentMethodLabel,
  recordSavedPaymentMethod,
  removeSavedPaymentMethod,
  setDefaultSavedPaymentMethod,
  type SavedPaymentMethod,
  type SavedPaymentMethodDb,
} from "./saved-payment-methods";

/** Snake-case DB row, the shape the lib maps from. */
type Row = {
  id: string;
  user_id: string;
  stripe_customer_id: string;
  stripe_payment_method_id: string;
  brand: string | null;
  last4: string;
  exp_month: number | null;
  exp_year: number | null;
  is_default: boolean;
  created_at: string;
};

function toRow(pm: SavedPaymentMethod, userId = "u1"): Row {
  return {
    id: pm.id,
    user_id: userId,
    stripe_customer_id: pm.stripeCustomerId,
    stripe_payment_method_id: pm.stripePaymentMethodId,
    brand: pm.brand,
    last4: pm.last4,
    exp_month: pm.expMonth,
    exp_year: pm.expYear,
    is_default: pm.isDefault,
    created_at: pm.createdAt,
  };
}

/** In-memory stand-in for the saved_payment_methods table. */
function fakeDb(seed: SavedPaymentMethod[] = []): { db: SavedPaymentMethodDb; rows: Row[] } {
  const rows: Row[] = seed.map((pm) => toRow(pm));
  const db: SavedPaymentMethodDb = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("SET is_default = FALSE")) {
        for (const r of rows) if (r.user_id === params?.[0]) r.is_default = false;
        return [];
      }
      if (sql.includes("SET is_default = TRUE WHERE user_id")) {
        const row = rows.find((r) => r.user_id === params?.[0] && r.stripe_payment_method_id === params?.[1]);
        if (row) row.is_default = true;
        return [];
      }
      if (sql.startsWith("DELETE FROM saved_payment_methods")) {
        const idx = rows.findIndex((r) => r.user_id === params?.[0] && r.stripe_payment_method_id === params?.[1]);
        if (idx >= 0) rows.splice(idx, 1);
        return [];
      }
      if (sql.includes("SET is_default = TRUE") && sql.includes("ORDER BY created_at DESC LIMIT 1")) {
        const mine = rows.filter((r) => r.user_id === params?.[0]).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
        if (mine[0]) mine[0].is_default = true;
        return [];
      }
      if (sql.includes("SELECT") && sql.includes("FROM saved_payment_methods")) {
        const mine = rows
          .filter((r) => r.user_id === params?.[0])
          .sort((a, b) => {
            if (a.is_default !== b.is_default) return a.is_default ? -1 : 1;
            return a.created_at < b.created_at ? 1 : -1;
          });
        return mine as unknown as never;
      }
      return [];
    },
    one: async (sql: string, params?: unknown[]) => {
      if (sql.includes("COUNT(*)")) {
        return { n: String(rows.filter((r) => r.user_id === params?.[0]).length) } as unknown as never;
      }
      if (sql.includes("INSERT INTO saved_payment_methods")) {
        if (rows.some((r) => r.stripe_payment_method_id === params?.[2])) return null;
        const row: Row = {
          id: `pm-row-${rows.length + 1}`,
          user_id: String(params?.[0]),
          stripe_customer_id: String(params?.[1]),
          stripe_payment_method_id: String(params?.[2]),
          brand: (params?.[3] as string | null) ?? null,
          last4: String(params?.[4]),
          exp_month: (params?.[5] as number | null) ?? null,
          exp_year: (params?.[6] as number | null) ?? null,
          is_default: Boolean(params?.[7]),
          created_at: new Date().toISOString(),
        };
        rows.push(row);
        return row as unknown as never;
      }
      if (sql.includes("FROM saved_payment_methods WHERE user_id")) {
        const row = rows.find((r) => r.user_id === params?.[0] && r.stripe_payment_method_id === params?.[1]);
        if (!row) return null;
        // The full-column select (PM_COLS) starts with `id::text` too,
        // so it must be checked before the id-only select.
        if (sql.includes("stripe_payment_method_id,")) return row as unknown as never;
        if (sql.includes("SELECT id::text")) return { id: row.id } as unknown as never;
        if (sql.includes("SELECT is_default")) return { is_default: row.is_default } as unknown as never;
        return row as unknown as never;
      }
      return null;
    },
  };
  return { db, rows };
}

const pm1: SavedPaymentMethod = {
  id: "row-1",
  stripePaymentMethodId: "pm_111",
  stripeCustomerId: "cus_1",
  brand: "visa",
  last4: "4242",
  expMonth: 12,
  expYear: 2028,
  isDefault: true,
  createdAt: "2026-12-25T00:00:00.000Z",
};

const pm2: SavedPaymentMethod = {
  id: "row-2",
  stripePaymentMethodId: "pm_222",
  stripeCustomerId: "cus_1",
  brand: "mastercard",
  last4: "5555",
  expMonth: 1,
  expYear: 2029,
  isDefault: false,
  createdAt: "2026-12-26T00:00:00.000Z",
};

describe("paymentMethodLabel", () => {
  test("formats brand, last4 and expiry, never a full number", () => {
    assert.equal(paymentMethodLabel(pm1), "Visa •• 4242 · exp 12/28");
    assert.equal(paymentMethodLabel({ ...pm1, brand: null, expMonth: null, expYear: null }), "Card •• 4242");
  });
});

describe("listSavedPaymentMethods", () => {
  test("returns default first, then newest", async () => {
    const { db } = fakeDb([pm2, pm1]);
    const list = await listSavedPaymentMethods("u1", db);
    assert.equal(list[0].stripePaymentMethodId, "pm_111");
    assert.equal(list[1].stripePaymentMethodId, "pm_222");
  });

  test("returns [] when the table is not set up (migration 043 missing)", async () => {
    const db: SavedPaymentMethodDb = {
      query: async () => {
        const error = new Error('relation "saved_payment_methods" does not exist') as Error & { code: string };
        error.code = "42P01";
        throw error;
      },
      one: async () => null,
    };
    assert.deepEqual(await listSavedPaymentMethods("u1", db), []);
  });
});

describe("recordSavedPaymentMethod", () => {
  test("the first card a user saves becomes the default", async () => {
    const { db, rows } = fakeDb([]);
    const saved = await recordSavedPaymentMethod(
      { userId: "u1", stripeCustomerId: "cus_1", stripePaymentMethodId: "pm_999", brand: "visa", last4: "4242", expMonth: 12, expYear: 2030 },
      db,
    );
    assert.ok(saved);
    assert.equal(saved.isDefault, true);
    assert.equal(rows.length, 1);
  });

  test("a later card does not steal the default unless asked", async () => {
    const { db } = fakeDb([pm1]);
    const saved = await recordSavedPaymentMethod(
      { userId: "u1", stripeCustomerId: "cus_1", stripePaymentMethodId: "pm_333", brand: "amex", last4: "0005", expMonth: 6, expYear: 2027 },
      db,
    );
    assert.ok(saved);
    assert.equal(saved.isDefault, false);
    const list = await listSavedPaymentMethods("u1", db);
    assert.equal(list[0].stripePaymentMethodId, "pm_111");
  });

  test("re-recording the same Stripe payment-method id is idempotent", async () => {
    const { db, rows } = fakeDb([pm1]);
    const saved = await recordSavedPaymentMethod(
      { userId: "u1", stripeCustomerId: "cus_1", stripePaymentMethodId: "pm_111", brand: "visa", last4: "4242", expMonth: 12, expYear: 2028 },
      db,
    );
    assert.ok(saved);
    assert.equal(saved.stripePaymentMethodId, "pm_111");
    assert.equal(rows.length, 1);
  });
});

describe("setDefaultSavedPaymentMethod", () => {
  test("moves the default to the chosen card", async () => {
    const { db } = fakeDb([pm1, pm2]);
    assert.equal(await setDefaultSavedPaymentMethod("u1", "pm_222", db), true);
    const list = await listSavedPaymentMethods("u1", db);
    assert.equal(list[0].stripePaymentMethodId, "pm_222");
    assert.equal(list[0].isDefault, true);
    assert.equal(list[1].isDefault, false);
  });

  test("returns false for a card that is not theirs", async () => {
    const { db } = fakeDb([pm1]);
    assert.equal(await setDefaultSavedPaymentMethod("u1", "pm_nope", db), false);
  });
});

describe("removeSavedPaymentMethod", () => {
  test("removing the default promotes the newest remaining card", async () => {
    const { db, rows } = fakeDb([pm1, pm2]);
    assert.equal(await removeSavedPaymentMethod("u1", "pm_111", db), true);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].stripe_payment_method_id, "pm_222");
    assert.equal(rows[0].is_default, true);
  });

  test("returns false for a card that is not theirs", async () => {
    const { db, rows } = fakeDb([pm1]);
    assert.equal(await removeSavedPaymentMethod("u1", "pm_nope", db), false);
    assert.equal(rows.length, 1);
  });
});

describe("getSavedPaymentMethod", () => {
  test("returns the card, and null for a missing id", async () => {
    const { db } = fakeDb([pm1]);
    assert.equal((await getSavedPaymentMethod("u1", "pm_111", db))?.last4, "4242");
    assert.equal(await getSavedPaymentMethod("u1", "pm_nope", db), null);
  });
});
