import assert from "node:assert/strict";
import { test } from "node:test";
import { favoritePrintKeys, shortDayLabel, todayString } from "./price-history";
import type { CollectionEntry } from "./collection-store";

function entry(partial: Partial<CollectionEntry> & { cardId: string }): CollectionEntry {
  return {
    id: partial.id ?? `entry-${partial.cardId}-${partial.printing ?? "none"}`,
    cardId: partial.cardId,
    kind: partial.kind ?? "raw",
    company: partial.company ?? null,
    grade: partial.grade ?? null,
    printing: partial.printing ?? null,
    wear: partial.wear ?? null,
    quantity: 1,
    addedAt: 0,
  };
}

test("today is a UTC date, so a late-night US refresh lands on the right day", () => {
  assert.equal(todayString(new Date("2026-12-02T03:00:00Z")), "2026-12-02");
  assert.equal(todayString(new Date("2026-12-02T23:30:00-05:00")), "2026-12-03");
});

test("chart labels are short month-day strings and pass garbage through", () => {
  assert.equal(shortDayLabel("2026-12-02"), "Dec 2");
  assert.equal(shortDayLabel("2026-01-15"), "Jan 15");
  assert.equal(shortDayLabel("not-a-date"), "not-a-date");
});

test("favorite prints dedupe by print key and default to the normal print", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "fossil-4", printing: "1st-edition-holo" }),
    entry({ cardId: "fossil-4", printing: "1st-edition-holo" }),
    entry({ cardId: "fossil-4" }),
    entry({ cardId: "base1-4", printing: "holofoil" }),
  ]);
  assert.deepEqual(
    prints.map((print) => print.key),
    ["fossil-4::1st-edition-holo", "fossil-4::normal", "base1-4::holofoil"],
  );
  assert.equal(prints[1]?.printSlug, "normal");
  assert.equal(prints[0]?.grade, null);
});

test("a graded favorite carries its company and grade so its query stays graded-only", () => {
  const prints = favoritePrintKeys([entry({ cardId: "fossil-4", printing: "1st-edition-holo", kind: "graded", company: "PSA", grade: "9" })]);
  assert.deepEqual(prints[0]?.grade, { company: "PSA", grade: "9" });
});

test("a graded entry with no company or grade falls back to a raw query", () => {
  const prints = favoritePrintKeys([entry({ cardId: "fossil-4", kind: "graded" })]);
  assert.equal(prints[0]?.grade, null);
});

test("the same print favorited raw and graded keeps the first entry seen", () => {
  const prints = favoritePrintKeys([
    entry({ cardId: "fossil-4", printing: "1st-edition-holo" }),
    entry({ cardId: "fossil-4", printing: "1st-edition-holo", kind: "graded", company: "PSA", grade: "9" }),
  ]);
  assert.equal(prints.length, 1);
  assert.equal(prints[0]?.grade, null);
});
