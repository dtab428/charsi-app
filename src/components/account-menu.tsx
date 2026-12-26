"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { CurrencySelect } from "@/components/currency";
import { DocumentTitleSync } from "@/components/document-title-sync";
import { MessagesNav } from "@/components/messages-nav";
import { NotificationBell } from "@/components/notification-bell";
import { Button } from "@/components/ui/button";
import { LogOut } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Pressable } from "@/components/ui/ripple";
import { setSiteHeaderHeight } from "@/lib/header-height";
import { HEADER_PILL_LINKS, MENU_SECTIONS } from "@/lib/nav";
import { sellerHref } from "@/lib/seller-profile";

export type Me = {
  configured: boolean;
  user: { id: string; name: string; avatar: string | null; provider: "discord" } | null;
};

const UNKNOWN = Symbol("unknown");
type Session = Me | typeof UNKNOWN;

let session: Session = UNKNOWN;
const listeners = new Set<() => void>();
let started = false;

function publish(next: Session) {
  session = next;
  listeners.forEach((listener) => listener());
}

function remember(value: Me | null) {
  publish(value ?? { configured: false, user: null });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!started) {
    started = true;
    fetch("/api/me")
      .then((response) => (response.ok ? (response.json() as Promise<Me>) : null))
      .then((value) => remember(value))
      .catch(() => {
        if (session === UNKNOWN) remember(null);
      });
  }
  return () => listeners.delete(listener);
}

function clientSession(): Session {
  return session;
}

function serverSession(): Session {
  return UNKNOWN;
}

export function useMe() {
  const current = useSyncExternalStore(subscribe, clientSession, serverSession);
  return {
    me: current === UNKNOWN ? null : current,
    known: current !== UNKNOWN,
    setMe: remember,
  };
}

export function useSigninNotice() {
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("signin");
    if (!result) return;
    url.searchParams.delete("signin");
    window.history.replaceState(null, "", url.pathname + url.search);
    if (result === "ok") toast.success("Signed in with Discord.");
    else if (result === "unconfigured") {
      void fetch("/api/me")
        .then((response) => (response.ok ? response.json() : null))
        .then((payload: { missing?: string[] } | null) => {
          const missing = payload?.missing?.length ? payload.missing.join(", ") : "DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, SESSION_SECRET";
          toast.error(`This deployment cannot read ${missing}. On the charsi-app project, each one needs Production checked. Saving them leaves the current deployment unchanged, so open Deployments and choose Redeploy.`, { duration: 20000 });
        });
    }
    else toast.error("Discord sign-in didn’t finish. Try once more.");
  }, []);
}

// The one sign-in button, used by the header's auth block AND by the
// signed-out notice on pages (My Listings, orders, account, seller
// dashboard, tickets, list-a-copy, giveaways, collection). Pages used to
// render <AccountMenu /> in that notice — the whole header nav cluster,
// hamburger pill included — so on mobile a signed-out visitor saw the
// pill inside the page instead of a sign-in button, and no working
// sign-in link at all (the menu's auth block server-renders a skeleton
// until /api/me resolves). The pill belongs only in the header: never
// render AccountMenu inside page content.
export function SignInButton() {
  return (
    <Pressable href="/api/auth/discord" sameTab className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground">
      Sign in with Discord
    </Pressable>
  );
}

// The one sign-out button, used by the header's auth block AND by the
// account hub's identity card (IA slice 3) — one implementation, so
// signing out can never drift between the two.
export function SignOutButton() {
  const { me, setMe } = useMe();

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    setMe(me ? { ...me, user: null } : me);
    toast("Signed out.");
    window.location.reload();
  }

  return (
    <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={signOut}>
      <LogOut className="size-4 shrink-0" aria-hidden />
      Sign out
    </Button>
  );
}

export function AccountMenu() {
  const { me, known } = useMe();
  const [menuOpen, setMenuOpen] = useState(false);
  useSigninNotice();

  // The auth block renders twice — once in the desktop row, once inside the
  // mobile menu — from this one helper, so sign-in/out can never drift
  // between the two. `compact` is the menu copy (stacked, full-width rows).
  // In the menu it sits at the TOP, above the nav sections, so the avatar
  // is visible without scrolling (Dan, Dec 25) — the divider lives on the
  // wrapper, not the block, so it reads as a header, not a footer.
  function authBlock(compact: boolean) {
    if (known && me?.user) {
      return (
        <div className={compact ? "flex flex-col items-start gap-2" : "flex items-center gap-2"}>
          {/* The avatar is the seller's public profile (v1: identity +
              their listings) — same link on desktop and in the mobile
              menu, since authBlock renders in both places. */}
          <Link href={sellerHref(me.user.id)} className="flex items-center gap-2 rounded-full hover:opacity-80" aria-label={`${me.user.name}'s seller profile`}>
            {me.user.avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={me.user.avatar} alt="" width={28} height={28} className="size-7 rounded-full" />
            ) : null}
            <span className="max-w-32 truncate text-sm text-[#f3ecdf]">{me.user.name}</span>
          </Link>
          <SignOutButton />
        </div>
      );
    }
    if (known) {
      return <SignInButton />;
    }
    return <Skeleton className="h-8 w-40 rounded-full bg-white/10" aria-hidden />;
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <CurrencySelect />
      {/* Slice 22: the bell lives in the header row on every width, so a
          signed-in user sees unread notifications without opening a menu. */}
      {known && me?.user ? <NotificationBell /> : null}
      {/* Dec 25 messaging build: the messages button sits next to the
          bell — same gold unread pill, same 60s poll. */}
      {known && me?.user ? <MessagesNav /> : null}
      {/* Mobile header avatar (Dan, Dec 25): the signed-in user's avatar
          sits in the top nav row too, next to the hamburger — the menu's
          top copy stays. Desktop already shows avatar + name in the row
          (authBlock below), so this copy is mobile-only. The name is
          capped and truncated with an ellipsis, and the link can shrink
          (min-w-0), so a long username can never crowd the row — the
          avatar stays visible and the name just shortens. */}
      {known && me?.user ? (
        <Link href={sellerHref(me.user.id)} className="flex min-w-0 items-center gap-1.5 md:hidden" aria-label={`${me.user.name}'s seller profile`}>
          {me.user.avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={me.user.avatar} alt="" width={32} height={32} className="size-8 shrink-0 rounded-full" />
          ) : (
            <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#2e2620] text-sm font-medium text-[#f3ecdf]">
              {me.user.name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <span className="max-w-24 truncate text-sm text-[#f3ecdf]">{me.user.name}</span>
        </Link>
      ) : null}
      {/* Desktop pill row (§38.1): unchanged links, hidden below md so the
          mobile header is one row. The About pill stays in this always-
          rendered nav, outside the sign-in conditional below. */}
      <nav aria-label="Site" className="hidden items-center gap-2 md:flex">
        {headerPills.map((link) => (
          <Pressable key={link.href} href={link.href} sameTab className="inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 px-3 text-sm hover:bg-white/10">
            <link.icon className="size-4 shrink-0 text-[#d4a574]" aria-hidden />
            {link.label}
          </Pressable>
        ))}
      </nav>
      {/* Mobile: one hamburger pill, nothing else in the row — the whole
          nav lives in the panel below, which is one tap away. The word
          "Menu" is gone (Dan, Dec 25): three bars that animate into an X
          when open take less real estate and everyone knows what they
          are. Bar centers sit 5px apart (2px bar + 3px gap), so the open
          state shifts the outer bars ±5px and rotates them 45°. */}
      <button
        type="button"
        className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 hover:bg-white/10 md:hidden"
        aria-label={menuOpen ? "Close menu" : "Menu"}
        aria-expanded={menuOpen}
        aria-controls="site-menu"
        onClick={() => setMenuOpen((open) => !open)}
      >
        <span className="flex flex-col items-center gap-[3px]" aria-hidden>
          <span className={`block h-[2px] w-5 rounded bg-[#f3ecdf] transition-all duration-200 ${menuOpen ? "translate-y-[5px] rotate-45" : ""}`} />
          <span className={`block h-[2px] w-5 rounded bg-[#f3ecdf] transition-all duration-200 ${menuOpen ? "opacity-0" : ""}`} />
          <span className={`block h-[2px] w-5 rounded bg-[#f3ecdf] transition-all duration-200 ${menuOpen ? "-translate-y-[5px] -rotate-45" : ""}`} />
        </span>
      </button>
      <div className="hidden items-center gap-2 md:flex">{authBlock(false)}</div>
      {menuOpen ? (
        <div id="site-menu" className="absolute inset-x-0 top-full z-40 flex max-h-[calc(100dvh-var(--site-header-height,9rem))] flex-col items-start gap-4 overflow-y-auto rounded-b-2xl border border-white/15 bg-[#2e2620] px-4 pt-3 pb-3 shadow-2xl shadow-black/60 md:hidden" onClick={() => setMenuOpen(false)}>
          {/* Mobile menu panel (Dec 25 contrast fix): a distinct surface,
              not the page background — the old bg-[#14110e] was identical
              to the page behind it, so the panel had no visible edge and
              the hero content under it looked clipped instead of covered.
              #2e2620 is clearly lighter, with a visible border, rounded
              bottom, and a heavy shadow so it reads as a sheet on top of
              the page. max-h uses the measured header height, so the
              panel bottom never passes the viewport bottom even when the
              header wraps — the last item is never cut off. */}
          <div className="w-full border-b border-white/10 pb-3">{authBlock(true)}</div>
          {MENU_SECTIONS.map((section) => (
            <div key={section.heading} className="w-full">
              <h2 className="mb-1 px-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">{section.heading}</h2>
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
          ))}
        </div>
      ) : null}
    </div>
  );
}

// Desktop pill order (§38.1): the row as it has always read — About first,
// Seller Dashboard last, so the new header link lands without shuffling
// the links Dan already knows.
const PILL_ORDER = ["/about", "/trades", "/collection", "/wishlist", "/listings", "/account", "/account/seller"];
const headerPills = [...HEADER_PILL_LINKS].sort((a, b) => PILL_ORDER.indexOf(a.href) - PILL_ORDER.indexOf(b.href));

// The Charsi logo link, shared by the site header (SiteHeader, with the
// brand mark) and the landing page's own header (text-only) — one
// implementation, so the logo can never drift between the two.
//
// Easter egg (Dec 26, Dan's audit): Charsi is named after the Diablo 2
// blacksmith, so tapping the logo makes her say her line, "What'cha need?"
// Navigation vs. greeting is a real conflict — a tap can't both show the
// bubble and leave the page — so the taps split the job:
//   - first tap: the bubble opens and the navigation is held (the greeting
//     is the point of the tap);
//   - next tap on the logo: the bubble dismisses AND the link navigates
//     home, so the logo still takes you home — one extra tap only while
//     the bubble is open.
// Tapping anywhere else, pressing Escape, or tapping the bubble itself
// dismisses it without navigating. The bubble is absolutely positioned,
// so opening it never shifts any layout (and never changes the header
// height the desk nav measures). No new dependency.
export function CharsiLogoLink({ className, children }: { className: string; children?: React.ReactNode }) {
  const [greetingOpen, setGreetingOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!greetingOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setGreetingOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setGreetingOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [greetingOpen]);

  return (
    <span ref={wrapRef} className="relative">
      <Link
        href="/"
        className={className}
        aria-expanded={greetingOpen}
        aria-controls="charsi-greeting"
        onClick={(event) => {
          // First tap greets instead of navigating; a tap while the bubble
          // is open lets the link navigate home (dismissing the bubble
          // with it), so the logo's home navigation still works.
          if (!greetingOpen) {
            event.preventDefault();
            setGreetingOpen(true);
          }
        }}
      >
        {children}
        Charsi
      </Link>
      {greetingOpen ? (
        <span
          id="charsi-greeting"
          role="status"
          onClick={() => setGreetingOpen(false)}
          className="absolute top-full left-0 z-50 mt-2 max-w-[calc(100vw-2rem)] rounded-xl border border-white/15 bg-[#2e2620] px-3 py-2 text-sm whitespace-nowrap text-[#f3ecdf] shadow-2xl shadow-black/60"
        >
          {/* Speech tail pointing up at the logo. */}
          <span aria-hidden className="absolute -top-1 left-4 size-2 rotate-45 border-t border-l border-white/15 bg-[#2e2620]" />
          {"What'cha need?"}
        </span>
      ) : null}
    </span>
  );
}

export function SiteHeader() {
  // The header's height is not fixed: on mobile the hamburger menu opens
  // a full-width panel under the row (§38.1), and on desktop the pills
  // can still wrap at narrower widths, so a hard-coded sticky offset for
  // the desk nav can never clear it everywhere (round 3 assumed two rows
  // and was still ~40px short at 390px). Measure the real height and publish
  // it as a CSS variable; the desk nav and the card anchors read it.
  // ResizeObserver re-measures on wrap changes, font loading, and
  // sign-in state changes; the resize listener is the fallback for
  // runtimes without it. The measure runs in useLayoutEffect, before
  // first paint, so no frame ever renders with the pre-measure fallback
  // once JS runs — and the fallback itself is width-aware (globals.css
  // raises it to 12rem at 480px and under), so even the no-JS window
  // clears the three-row header.
  const headerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const sync = () => setSiteHeaderHeight(document.documentElement, header.offsetHeight);
    sync();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(sync);
      observer.observe(header);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  return (
    <header ref={headerRef} className="sticky top-0 z-30 border-b border-white/10 bg-[#14110e]/90 backdrop-blur-md">
      {/* Tab title carries the unread count (brand slice, Dec 25) —
          mounted here so it runs on every page, signed in or out. */}
      <DocumentTitleSync />
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3 px-4 py-3">
        <CharsiLogoLink className="flex items-center gap-2 font-serif text-3xl leading-none italic tracking-tight">
          {/* The brand mark — the same ball-on-anvil file as the favicon
              (src/app/icon.svg), so header logo and tab icon are
              literally the same brand. Decorative: the link text names it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" width={30} height={30} className="size-[30px] shrink-0" />
        </CharsiLogoLink>
        <AccountMenu />
      </div>
    </header>
  );
}
