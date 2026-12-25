import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Display currency (Dan, Dec 25): the persistent home for the
// preference lives in account settings — the header switcher stays,
// but the setting itself must be findable here. Source check: the
// settings page is a server component with DB calls, so it is not
// rendered in tests.
test("account settings has a display currency section", () => {
  const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("CurrencySelect"), "settings must render the currency control");
  assert.ok(source.includes('label="Display currency"'), "settings currency control must be labelled");
  assert.ok(source.includes("Display currency"), "settings must have a Display currency section");
  assert.ok(
    source.includes("Checkout always charges in US dollars"),
    "settings must say plainly that checkout always charges in USD — the switcher is display-only",
  );
});
