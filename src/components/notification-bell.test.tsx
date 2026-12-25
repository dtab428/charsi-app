import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NotificationBell } from "./notification-bell";

// Bell dropdown clipping (Dec 25, Dan's phone screenshot): the old
// `absolute right-0` panel ran off the left edge on a 390px phone —
// the bell sits mid-header, so a 358px panel had nowhere to go.
// The fix is CSS anchor positioning with a max() clamp (see
// globals.css): the panel hangs below the bell and its left edge is
// floored at 1rem, so it can never clip on any width, with a
// viewport-right-anchored fallback for browsers without anchor
// support. Same placement rule on mobile and desktop.

function bellSource(): string {
  return readFileSync(new URL("./notification-bell.tsx", import.meta.url), "utf8");
}

function globalsSource(): string {
  return readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
}

test("bell renders a button with the unread badge slot", () => {
  const rendered = renderToStaticMarkup(<NotificationBell />);
  assert.match(rendered, /aria-label="Notifications"/);
  assert.match(rendered, /notification-bell-anchor/);
});

test("bell button is the CSS anchor", () => {
  const source = bellSource();
  assert.match(source, /notification-bell-anchor/);
  // The anchor-name rule itself lives in globals.css, on that class.
  assert.match(globalsSource(), /anchor-name: --notification-bell/);
});

test("bell panel uses the anchored panel class, not absolute right-0", () => {
  const source = bellSource();
  assert.match(source, /notification-bell-panel/);
  // The doc comment mentions the old class by name; assert on the
  // JSX className, not the comment.
  assert.doesNotMatch(source, /className="absolute right-0/);
});

test("globals.css anchors the panel below the bell with a viewport clamp", () => {
  const css = globalsSource();
  assert.match(css, /\.notification-bell-panel/);
  assert.match(css, /position-anchor: --notification-bell/);
  assert.match(css, /top: calc\(anchor\(bottom\) \+ 0\.5rem\)/);
  // The clamp: left edge never closer than 1rem to the viewport edge,
  // and the panel's right edge never past the bell's right edge.
  assert.match(css, /left: max\(1rem, calc\(anchor\(right\) - 24rem\)\)/);
});

test("globals.css keeps a non-anchor fallback that stays in view", () => {
  const css = globalsSource();
  // Fallback (outside @supports): fixed, viewport-right-anchored.
  assert.match(css, /@supports \(position-anchor: --notification-bell\)/);
  assert.match(css, /position: fixed;\n  top: 3\.5rem;\n  right: 1rem;/);
  assert.match(css, /width: min\(24rem, calc\(100vw - 2rem\)\)/);
});

test("header renders the bell for a signed-in user", () => {
  const source = readFileSync(new URL("./account-menu.tsx", import.meta.url), "utf8");
  assert.match(source, /import \{ NotificationBell \} from "@\/components\/notification-bell"/);
  assert.match(source, /\{known && me\?\.user \? <NotificationBell \/> : null\}/);
});
