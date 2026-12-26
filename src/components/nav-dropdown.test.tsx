import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DesktopNavDropdowns } from "./nav-dropdown";
import { MENU_LINKS, MENU_SECTIONS, NAV_GROUPS } from "../lib/nav";

// Desktop nav dropdowns (Dan, Dec 25): on desktop the flat pill row was
// limiting, so wide viewports get one dropdown per nav group — the same
// MENU_SECTIONS the mobile menu uses. The panels render in the DOM while
// closed (hidden), so the server render holds every link and the open
// state never remounts; display:none keeps closed links out of the tab
// order. Behavior (click toggle, outside click, Escape, arrows, hover)
// is client-side, so it is pinned by source checks like the hamburger
// tests in account-menu.test.tsx.

function html(): string {
  return renderToStaticMarkup(<DesktopNavDropdowns />);
}

// React escapes & as &amp; in static markup — "Support & info" renders
// as "Support &amp; info".
const esc = (value: string): string => value.replace(/&/g, "&amp;");

test("desktop nav renders one dropdown per nav group", () => {
  const rendered = html();
  for (const group of NAV_GROUPS) {
    assert.ok(rendered.includes(`>${esc(group)}<`), `missing dropdown trigger: ${group}`);
  }
  assert.equal((rendered.match(/aria-haspopup="true"/g) ?? []).length, NAV_GROUPS.length, "one trigger per group");
});

test("dropdown triggers are closed by default and wired to their panels", () => {
  const rendered = html();
  assert.equal((rendered.match(/aria-expanded="false"/g) ?? []).length, NAV_GROUPS.length, "all triggers closed by default");
  for (const group of NAV_GROUPS) {
    const id = `nav-dropdown-${group.toLowerCase().replace(/[^a-z]+/g, "-")}`;
    assert.ok(rendered.includes(`aria-controls="${id}"`), `trigger missing aria-controls: ${id}`);
    assert.ok(rendered.includes(`id="${id}"`), `panel missing id: ${id}`);
  }
});

test("dropdown panels hold every link — the full set, grouped like mobile", () => {
  const rendered = html();
  // Menu links only: footer-only links (Developers, IA slice 4) are
  // findable from the footer, never from a nav menu.
  for (const link of MENU_LINKS) {
    assert.ok(rendered.includes(`href="${link.href}"`), `dropdown missing: ${link.href}`);
    assert.ok(rendered.includes(`>${esc(link.label)}<`), `dropdown missing label: ${link.label}`);
  }
  for (const section of MENU_SECTIONS) {
    assert.ok(rendered.includes(`aria-label="${esc(section.heading)}"`), `panel missing group label: ${section.heading}`);
  }
});

test("dropdown panels are hidden while closed and desktop-only", () => {
  const rendered = html();
  // The nav itself is desktop-only, like the pill row it replaces.
  assert.ok(rendered.includes("hidden items-center gap-2 md:flex"), "dropdown nav must be hidden below md");
  // Each panel carries hidden until its group opens.
  assert.equal((rendered.match(/max-h-\[calc\(100dvh-8rem\)\] w-64[^"]*hidden/g) ?? []).length, NAV_GROUPS.length, "all panels hidden while closed");
});

test("dropdown triggers show a chevron that marks the open state", () => {
  const rendered = html();
  assert.equal((rendered.match(/lucide-chevron-down/g) ?? []).length, NAV_GROUPS.length, "one chevron per trigger");
});

test("dropdown panels cannot overflow the viewport or push the header taller", () => {
  const rendered = html();
  // Right-aligned to the trigger, viewport-capped height, scrollable.
  assert.ok(rendered.includes("absolute top-full right-0"), "panels must hang under their trigger, right-aligned");
  assert.ok(rendered.includes("max-h-[calc(100dvh-8rem)]"), "panel height must be capped at the viewport");
  assert.ok(rendered.includes("overflow-y-auto"), "tall panels must scroll within the viewport");
});

test("click toggles one group at a time", () => {
  const source = readFileSync(new URL("./nav-dropdown.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("useState<NavGroup | null>(null)"), "one open group at a time, none open by default");
  assert.ok(source.includes("setOpenGroup((current) => (current === heading ? null : heading))"), "click must toggle its group");
});

test("outside click and Escape close the dropdown, Escape refocuses the trigger", () => {
  const source = readFileSync(new URL("./nav-dropdown.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('document.addEventListener("pointerdown"'), "outside click must close the dropdown");
  assert.ok(source.includes("!navRef.current.contains(event.target as Node)"), "outside click must ignore clicks inside the nav");
  assert.ok(source.includes('event.key !== "Escape"'), "Escape must close the dropdown");
  assert.ok(source.includes("triggerRefs.current[index]?.focus()"), "Escape must return focus to the trigger");
});

test("arrow keys move between links, Home and End jump to the ends", () => {
  const source = readFileSync(new URL("./nav-dropdown.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('"ArrowDown"'), "ArrowDown must move focus");
  assert.ok(source.includes('"ArrowUp"'), "ArrowUp must move focus");
  assert.ok(source.includes('"Home"'), "Home must jump to the first link");
  assert.ok(source.includes('"End"'), "End must jump to the last link");
  // Arrow keys wrap at the ends instead of stranding focus.
  assert.ok(source.includes("(at + 1) % links.length"), "ArrowDown must wrap to the first link");
  assert.ok(source.includes("(at - 1 + links.length) % links.length"), "ArrowUp must wrap to the last link");
});

test("hover opens only on pointer devices, with a close delay", () => {
  const source = readFileSync(new URL("./nav-dropdown.tsx", import.meta.url), "utf8");
  assert.ok(source.includes('matchMedia("(hover: hover)")'), "hover must be guarded to pointer devices");
  assert.ok(source.includes("HOVER_CLOSE_MS"), "hover close must wait so the pointer can reach the panel");
});

test("tabbing away and picking a link both close the dropdown", () => {
  const source = readFileSync(new URL("./nav-dropdown.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("onGroupBlur"), "tabbing out of the dropdown must close it");
  assert.ok(source.includes("event.currentTarget.contains(event.relatedTarget as Node)"), "blur must ignore focus moving within the dropdown");
  assert.ok(source.includes("onClick={() => setOpenGroup(null)}"), "picking a link must close the dropdown");
});

test("dropdowns reuse the mobile menu's grouping — same sections, same links", () => {
  const source = readFileSync(new URL("./nav-dropdown.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("MENU_SECTIONS.map"), "dropdowns must render the shared menu sections, not a second grouping");
  assert.ok(!source.includes("PILL_ORDER"), "dropdowns must not rebuild the old pill order");
});
