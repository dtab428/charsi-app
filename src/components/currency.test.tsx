import assert from "node:assert/strict";
import { test } from "node:test";
import { dualPrice } from "./currency";
import type { FxTable } from "../lib/fx";

const table: FxTable = { base: "USD", date: "2026-11-18", rates: { EUR: 0.92, GBP: 0.78, JPY: 155 } };

// Dual display (Dan, Dec 25): checkout always charges in USD, so a
// listing price shows USD first and the preferred-currency equivalent
// in parentheses — never a conversion away from USD.
test("dual price shows USD first with the preferred equivalent in parentheses", () => {
  assert.equal(dualPrice(1200, "USD", "EUR", table), "$1,200 (≈ €1,104)");
  assert.equal(dualPrice(39.95, "USD", "EUR", table), "$39.95 (≈ €36.75)");
  assert.equal(dualPrice(1200, "USD", "JPY", table), "$1,200 (≈ ¥186,000)");
});

test("dual price stays plain USD when the preferred currency is USD", () => {
  assert.equal(dualPrice(1200, "USD", "USD", table), "$1,200");
});

test("dual price stays plain USD when no rate is available", () => {
  assert.equal(dualPrice(1200, "USD", "EUR", null), "$1,200");
  assert.equal(dualPrice(1200, "USD", "CAD", table), "$1,200");
});

test("dual price handles a missing amount", () => {
  assert.equal(dualPrice(null, "USD", "EUR", table), "—");
  assert.equal(dualPrice(undefined, "USD", "EUR", table), "—");
});
