import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TOAST_STYLE_VARS, Toaster } from "./sonner";
import { ToastCheckIcon } from "./toast-check";

function html(element: React.ReactElement): string {
  return renderToStaticMarkup(element);
}

/**
 * Toast prominence (Dec 25): the old toast used the popover surface
 * (#241f1a) on the page background (#14110e) with a 12%-opacity border,
 * so "Price updated." blended into the page and got lost. These tests
 * lock in the fix: toasts sit on a clearly distinct surface, and
 * success toasts use the cream primary surface with dark text.
 *
 * Sonner renders its toasts client-side in a portal, so the values never
 * appear in server-rendered markup — the test asserts on the exported
 * style-vars object the Toaster passes through.
 */
test("toaster carries the prominent toast surfaces", () => {
  const vars = TOAST_STYLE_VARS as Record<string, string>;
  // Elevated warm surface, clearly lighter than the page (#14110e),
  // the card (#1c1814) and the old popover (#241f1a).
  assert.equal(vars["--normal-bg"], "#2e2822");
  assert.equal(vars["--normal-text"], "#f3ecdf");
  assert.equal(vars["--normal-border"], "rgb(240 226 200 / 45%)");
  // Success is the cream primary surface with dark text.
  assert.equal(vars["--success-bg"], "#f0e2c8");
  assert.equal(vars["--success-text"], "#231c14");
  assert.equal(vars["--success-border"], "#d4a574");
  // Errors stay readable: dark surface, terracotta border.
  assert.equal(vars["--error-bg"], "#2e1f1a");
  assert.equal(vars["--error-border"], "#d4654f");
  // And the Toaster still renders (empty section server-side; the
  // toasts mount client-side in a portal).
  assert.match(html(<Toaster />), /data-sonner-toaster|<section/);
});

test("success check draws itself in and is fully drawn with reduced motion", () => {
  const markup = html(<ToastCheckIcon />);
  assert.match(markup, /<svg[^>]*class="[^"]*toast-check[^"]*"/);
  assert.match(markup, /<path[^>]*class="[^"]*toast-check-path[^"]*"/);
  assert.match(markup, /d="M4\.5 12\.5l5 5L19\.5 7"/);

  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  // The dash hides the check until the draw animation runs.
  assert.match(css, /@keyframes toast-check-draw/);
  assert.match(css, /\.toast-check-path\s*\{[^}]*stroke-dashoffset:\s*22/);
  // Reduced motion: no animation, check fully drawn.
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.toast-check-path \{[^}]*\}/);
  assert.ok(reduced, "expected a reduced-motion rule for the toast check");
  assert.match(reduced[0], /animation:\s*none/);
  assert.match(reduced[0], /stroke-dashoffset:\s*0/);
  // The toast lifts off the page with a hard shadow.
  assert.match(css, /\.toaster \[data-sonner-toast\]\s*\{[^}]*box-shadow:/);
});
