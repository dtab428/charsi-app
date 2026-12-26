"use client";

import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { ChevronDown } from "lucide-react";
import { Pressable } from "@/components/ui/ripple";
import { MENU_SECTIONS, type NavGroup } from "@/lib/nav";

// Desktop nav dropdowns (Dan, Dec 25): on desktop the flat pill row was
// limiting — seven pills in a row, the other eleven links only reachable
// from the mobile menu. Wide viewports now get one dropdown per nav
// group, reusing the exact MENU_SECTIONS the mobile menu and footer
// already share, so the full link set is one click away and mobile and
// desktop never disagree about the grouping. The dropdowns are
// desktop-only (hidden below md); the hamburger panel is untouched.
//
// Behavior: click toggles (one open at a time); hover on pointer devices
// opens on enter and closes 150ms after leave, so the pointer can travel
// into the panel; outside click, Escape, and tabbing away all close.
// Arrow keys move between the links, Home/End jump to the ends, and
// Escape returns focus to the trigger. Panels are absolutely positioned
// (never move the layout) and right-aligned to their trigger, with a
// viewport-capped height, so they can never overflow the viewport edge
// or push the header taller — the measured header height is unaffected.
const HOVER_CLOSE_MS = 150;

function panelId(heading: NavGroup): string {
  return `nav-dropdown-${heading.toLowerCase().replace(/[^a-z]+/g, "-")}`;
}

export function DesktopNavDropdowns() {
  const [openGroup, setOpenGroup] = useState<NavGroup | null>(null);
  // Hover support is a device capability, not state that changes — read
  // it once in the initializer (rendered output never depends on it,
  // only the mouse handlers, so server and client render identically).
  const [canHover] = useState(() => typeof window !== "undefined" && window.matchMedia("(hover: hover)").matches);
  const navRef = useRef<HTMLElement | null>(null);
  const triggerRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const panelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  // Outside click and Escape close the open dropdown; Escape returns
  // focus to the trigger that opened it, so a keyboard user is not left
  // stranded in the page.
  useEffect(() => {
    if (openGroup === null) return;
    function onPointerDown(event: PointerEvent) {
      if (navRef.current && !navRef.current.contains(event.target as Node)) setOpenGroup(null);
    }
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape") return;
      const index = MENU_SECTIONS.findIndex((section) => section.heading === openGroup);
      setOpenGroup(null);
      triggerRefs.current[index]?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openGroup]);

  function panelLinks(index: number): HTMLAnchorElement[] {
    const panel = panelRefs.current[index];
    if (!panel) return [];
    return Array.from(panel.querySelectorAll("a"));
  }

  function focusLink(index: number, position: number) {
    panelLinks(index)[position]?.focus();
  }

  function openSection(index: number) {
    setOpenGroup(MENU_SECTIONS[index].heading);
  }

  function toggleSection(heading: NavGroup) {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setOpenGroup((current) => (current === heading ? null : heading));
  }

  function onGroupEnter(heading: NavGroup) {
    if (!canHover) return;
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setOpenGroup(heading);
  }

  function onGroupLeave() {
    if (!canHover) return;
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpenGroup(null), HOVER_CLOSE_MS);
  }

  // Tabbing out of the whole dropdown closes it — focus leaving the
  // wrapper means the user has moved on.
  function onGroupBlur(event: FocusEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpenGroup(null);
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      openSection(index);
      focusLink(index, 0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openSection(index);
      focusLink(index, panelLinks(index).length - 1);
    }
  }

  function onPanelKeyDown(event: KeyboardEvent<HTMLDivElement>, index: number) {
    const links = panelLinks(index);
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusLink(index, (at + 1) % links.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusLink(index, (at - 1 + links.length) % links.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusLink(index, 0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusLink(index, links.length - 1);
    }
  }

  return (
    <nav ref={navRef} aria-label="Site" className="hidden items-center gap-2 md:flex">
      {MENU_SECTIONS.map((section, index) => {
        const open = openGroup === section.heading;
        return (
          <div
            key={section.heading}
            className="relative"
            onMouseEnter={() => onGroupEnter(section.heading)}
            onMouseLeave={onGroupLeave}
            onBlur={onGroupBlur}
          >
            <button
              type="button"
              ref={(element) => {
                triggerRefs.current[index] = element;
              }}
              aria-haspopup="true"
              aria-expanded={open}
              aria-controls={panelId(section.heading)}
              onClick={() => toggleSection(section.heading)}
              onKeyDown={(event) => onTriggerKeyDown(event, index)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 px-3 text-sm hover:bg-white/10 ${open ? "bg-white/10" : ""}`}
            >
              {section.heading}
              <ChevronDown className={`size-4 shrink-0 text-[#d4a574] transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
            </button>
            {/* The panel stays in the DOM while closed (hidden), so the
                links are always present for the server render and the
                open state never remounts — display:none keeps the closed
                links out of the tab order. Right-aligned to the trigger
                and viewport-capped, so it can never run off the right
                edge or below the fold. */}
            <div
              id={panelId(section.heading)}
              aria-label={section.heading}
              ref={(element) => {
                panelRefs.current[index] = element;
              }}
              onClick={() => setOpenGroup(null)}
              onKeyDown={(event) => onPanelKeyDown(event, index)}
              className={`absolute top-full right-0 z-40 mt-2 max-h-[calc(100dvh-8rem)] w-64 overflow-y-auto rounded-2xl border border-white/15 bg-[#2e2620] p-2 shadow-2xl shadow-black/60 ${open ? "" : "hidden"}`}
            >
              <div className="flex flex-col items-start gap-1">
                {section.links.map((link) => (
                  <Pressable
                    key={link.href}
                    href={link.href}
                    sameTab
                    className="inline-flex h-9 w-full items-center gap-2 rounded-lg px-2 text-sm text-[#f3ecdf] hover:bg-white/10"
                  >
                    <link.icon className="size-4 shrink-0 text-[#d4a574]" aria-hidden />
                    {link.label}
                  </Pressable>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </nav>
  );
}
