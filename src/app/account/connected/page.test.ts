import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// IA restructure slice 3: the account page's Connected accounts
// section (§6) — link Reddit/Instagram/X/Facebook/eBay, the
// verification flow, and the claim queue — now lives on
// /account/connected. Source checks: the page is a server component
// with DB calls, so it is not rendered in tests — the inventory below
// is the no-info-lost check. The section moved as-is (same stores,
// same actions, same copy); the claim queue is a visible subsection
// here, not a link buried in body text.
const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const accountSource = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

test("connected page carries every control from the old §6", () => {
  // Link form: platform select + handle.
  assert.ok(source.includes('name="provider"'), "page must carry the platform select");
  assert.ok(source.includes('name="handle"'), "page must carry the handle input");
  assert.ok(source.includes("SOCIAL_PROVIDERS"), "page must list the social providers");
  assert.ok(source.includes("Connect account"), "page must carry the connect button");
  // Verification: claim code shown, Verify + Unlink per account.
  assert.ok(source.includes("claimCode"), "page must show the claim code to post");
  assert.ok(source.includes("verifyNote"), "page must show each platform's verify note");
  assert.ok(source.includes("Verify"), "page must carry the Verify button");
  assert.ok(source.includes("Unlink"), "page must carry the Unlink button");
  // Statuses.
  for (const status of ["verified", "check failed", "pending verification"]) {
    assert.ok(source.includes(status), `page must show the ${status} status`);
  }
  // Explainer copy.
  assert.ok(source.includes("Link the accounts you sell under"), "page must carry the section intro");
  assert.ok(source.includes("No passwords, no OAuth tokens"), "page must carry the no-passwords explainer");
  assert.ok(source.includes("No accounts connected yet"), "page must cover the empty state");
});

test("connected page keeps the same save actions, redirecting to itself", () => {
  for (const action of ["connectSocialAccount", "verifySocialAccount", "unlinkSocialAccount"]) {
    assert.ok(source.includes(action), `page must carry ${action}`);
  }
  assert.ok(source.includes('redirect("/account/connected?socials='), "connect save must redirect to the new page");
  assert.ok(source.includes('redirect("/account/connected?socials=verified"'), "verify save must redirect to the new page");
  assert.ok(source.includes('redirect(`/account/connected?socials=${removed ? "unlinked" : "error"}`'), "unlink save must redirect to the new page");
  assert.ok(!source.includes('redirect("/account?socials='), "no save may still redirect to the old /account landing");
});

test("claim queue is a visible subsection, not a link buried in body text", () => {
  assert.ok(source.includes('id="claim-queue"'), "claim queue must be its own subsection");
  assert.ok(source.includes("Claim queue"), "claim queue subsection must be headed");
  assert.ok(source.includes('href="/claims"'), "claim queue subsection must link to the queue");
  assert.ok(source.includes("Open the claim queue"), "claim queue subsection must label the link");
  assert.ok(source.includes("a find becomes a draft only when the seller claims it"), "claim queue subsection must explain claiming");
});

test("account hub no longer duplicates the connected-accounts section", () => {
  for (const moved of ["connectSocialAccount", "verifySocialAccount", "unlinkSocialAccount", "SOCIAL_NOTICES", "Connect account"]) {
    assert.ok(!accountSource.includes(moved), `hub must not still carry ${moved}`);
  }
  assert.ok(accountSource.includes('href="/account/connected"'), "hub must link to the connected page");
  assert.ok(accountSource.includes("connectedSummary"), "hub must render a connected-accounts summary");
});
