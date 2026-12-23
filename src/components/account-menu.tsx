"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { CurrencySelect } from "@/components/currency";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Pressable } from "@/components/ui/ripple";
import { setSiteHeaderHeight } from "@/lib/header-height";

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

export function AccountMenu() {
  const { me, known, setMe } = useMe();
  useSigninNotice();

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    setMe(me ? { ...me, user: null } : me);
    toast("Signed out.");
    window.location.reload();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <CurrencySelect />
      <Pressable href="/about" sameTab className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10">
        About
      </Pressable>
      <Pressable href="/trades" sameTab className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10">
        Trades
      </Pressable>
      <Pressable href="/collection" sameTab className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10">
        My Collection
      </Pressable>
      <Pressable href="/wishlist" sameTab className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10">
        My Wishlist
      </Pressable>
      <Pressable href="/listings" sameTab className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10">
        Marketplace
      </Pressable>
      <Pressable href="/account" sameTab className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10">
        Account
      </Pressable>
      {known && me?.user ? (
        <div className="flex items-center gap-2">
          {me.user.avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={me.user.avatar} alt="" width={28} height={28} className="size-7 rounded-full" />
          ) : null}
          <span className="max-w-32 truncate text-sm text-[#f3ecdf]">{me.user.name}</span>
          <Button type="button" size="sm" variant="ghost" onClick={signOut}>
            Sign out
          </Button>
        </div>
      ) : known ? (
        <Pressable href="/api/auth/discord" sameTab className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground">
          Sign in with Discord
        </Pressable>
      ) : (
        <Skeleton className="h-8 w-40 rounded-full bg-white/10" aria-hidden />
      )}
    </div>
  );
}

export function SiteHeader() {
  // The header's height is not fixed: its pills wrap to two or three rows
  // under the logo at phone widths, so a hard-coded sticky offset for the
  // desk nav can never clear it everywhere (round 3 assumed two rows and
  // was still ~40px short at 390px). Measure the real height and publish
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
      <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="font-serif text-3xl leading-none italic tracking-tight">
          Charsi
        </Link>
        <AccountMenu />
      </div>
    </header>
  );
}
