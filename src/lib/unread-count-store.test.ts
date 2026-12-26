import assert from "node:assert/strict";
import { test } from "node:test";
import {
  displayUnreadCount,
  formatTitleWithCount,
  getUnreadCount,
  setUnreadCount,
  subscribeUnreadCount,
} from "./unread-count-store";

// Tab-title count (brand slice, Dec 25): the title prefix must match
// the bell badge exactly, and applying it twice must be a no-op.

test("zero unread returns the plain title", () => {
  assert.equal(formatTitleWithCount("Charsi", 0), "Charsi");
  assert.equal(formatTitleWithCount("About · Charsi", 0), "About · Charsi");
});

test("positive counts prefix the title", () => {
  assert.equal(formatTitleWithCount("Charsi", 3), "(3) Charsi");
  assert.equal(formatTitleWithCount("About · Charsi", 1), "(1) About · Charsi");
});

test("above 99 the badge cap applies, like the bell", () => {
  assert.equal(displayUnreadCount(99), "99");
  assert.equal(displayUnreadCount(100), "99+");
  assert.equal(formatTitleWithCount("Charsi", 250), "(99+) Charsi");
});

test("re-applying replaces an existing prefix instead of stacking", () => {
  assert.equal(formatTitleWithCount("(3) Charsi", 5), "(5) Charsi");
  assert.equal(formatTitleWithCount("(99+) Charsi", 0), "Charsi");
  assert.equal(formatTitleWithCount("(3) Charsi", 3), "(3) Charsi");
});

test("store notifies subscribers on change, and not on a no-op set", () => {
  setUnreadCount(0);
  let calls = 0;
  const unsubscribe = subscribeUnreadCount(() => {
    calls += 1;
  });
  try {
    setUnreadCount(4);
    assert.equal(getUnreadCount(), 4);
    assert.equal(calls, 1);
    setUnreadCount(4);
    assert.equal(calls, 1);
    setUnreadCount(0);
    assert.equal(calls, 2);
  } finally {
    unsubscribe();
    setUnreadCount(0);
  }
});

test("negative counts clamp to zero", () => {
  setUnreadCount(-2);
  assert.equal(getUnreadCount(), 0);
  setUnreadCount(0);
});
