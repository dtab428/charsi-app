import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// PWA slice (Dec 25, Dan): free Add to Home Screen on iOS. The manifest
// + icons already exist; the one missing piece was the appleWebApp meta
// in the root layout — without it Safari never offers the standalone,
// full-screen app launch. Pin it so a later layout edit can't silently
// drop the install path again.
test("root layout carries the iOS Add to Home Screen metadata", () => {
  const source = readFileSync(new URL("./layout.tsx", import.meta.url), "utf8");
  assert.match(source, /appleWebApp:\s*\{/);
  assert.match(source, /capable:\s*true/);
  assert.match(source, /title:\s*"Charsi"/);
  assert.match(source, /statusBarStyle:\s*"black-translucent"/);
});
