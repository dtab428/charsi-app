import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The Desk is the front door for everyone (Dec 25, Dan): typing a
// list, matching cards, the dropdown, pulling cards, and the sales/comp
// read need no account, so the home page must render the Desk with no
// session check, no redirect, and no landing branch. Account-bound
// actions (saving to a collection/wishlist) still ask for sign-in at
// the point of use, inside the Desk itself — never at the door.
test("home page renders the Desk with no sign-in gate", () => {
  const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /currentUser|homeVariant|redirect|session|LandingPage/i);
  assert.match(source, /<Desk \/>/);
});
