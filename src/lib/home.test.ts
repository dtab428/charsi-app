import assert from "node:assert/strict";
import { test } from "node:test";
import { homeVariant } from "./home";

test("homeVariant: signed-in users keep the Desk homepage", () => {
  assert.equal(
    homeVariant({ id: "123456789", name: "dan", avatar: null, provider: "discord" }),
    "desk",
  );
});

test("homeVariant: signed-out visitors get the animated landing", () => {
  assert.equal(homeVariant(null), "landing");
});
