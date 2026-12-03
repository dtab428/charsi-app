import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The site is dark-only (html carries the `dark` class), but native
// controls such as <select> carets are painted by the browser, not by
// Tailwind. Without color-scheme: dark the browser draws them in
// light-mode colors — a black caret on a dark background, invisible.
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

test("the root declares color-scheme: dark so native select carets stay visible", () => {
  assert.match(css, /:root\s*\{[^}]*color-scheme:\s*dark/);
});
