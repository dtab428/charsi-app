import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LandingPage } from "@/components/landing";
import AboutPage from "./page";

// Landing nav link (Dec 22): /about is the landing's own route, so
// signed-in users — who get the Desk at `/` — can reach it from the
// header. It renders the same LandingPage with no session gate.
test("about route renders the landing page", () => {
  const rendered = renderToStaticMarkup(<AboutPage />);
  assert.match(rendered, /Turning Discord into a marketplace/);
  assert.match(rendered, /How it works/);
});

test("about route renders exactly the same landing as the front door", () => {
  assert.equal(renderToStaticMarkup(<AboutPage />), renderToStaticMarkup(<LandingPage />));
});

test("about route has no session gate and never redirects to the Desk", () => {
  const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /currentUser|homeVariant|redirect|session/i);
});
