"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnvilIcon } from "@/components/charsi-icons";
import { useMe } from "@/components/account-menu";

/**
 * Slice 25 — the animated landing, at /about since Dec 25 (the Desk is
 * the front door for everyone now, so `src/app/page.tsx` renders the
 * Desk for signed-in and signed-out visitors alike). This page is the
 * sign-up funnel for slice 11, so every CTA points at the owner
 * sign-up flow at /servers/join.
 *
 * The tour animates the feature set from spec §26–§27 with real product
 * behavior, not stock filler. Scenes marked "Live in beta" run in the
 * test server today; scenes marked "Rolling out" follow the spec's
 * feature list and land with the slices behind this page. Example prices
 * are illustrative — they are labelled as such and are never presented
 * as live comps.
 *
 * Animated but fast: pure CSS keyframes, no video, no images, and every
 * animated panel has a fixed min-height so the loops never shift layout.
 * Scroll reveals only hide content once JS has run; without JS (or with
 * reduced motion) everything renders in its final state.
 */

const JOIN_HREF = "/servers/join";
const SIGNIN_HREF = "/api/auth/discord";

function useReveal() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.classList.add("landing-js");
    const targets = Array.from(root.querySelectorAll(".landing-reveal"));
    if (!("IntersectionObserver" in window)) {
      targets.forEach((target) => target.classList.add("landing-reveal-visible"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("landing-reveal-visible");
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.12 },
    );
    targets.forEach((target) => observer.observe(target));
    return () => observer.disconnect();
  }, []);
  return rootRef;
}

type Status = "live" | "rolling";

function StatusPill({ status }: { status: Status }) {
  return status === "live" ? (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-xs font-medium text-emerald-300">
      <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden />
      Live in beta
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-xs font-medium text-amber-300">
      <span className="size-1.5 rounded-full bg-amber-400" aria-hidden />
      Rolling out
    </span>
  );
}

function Scene({
  index,
  status,
  title,
  copy,
  children,
}: {
  index: string;
  status: Status;
  title: string;
  copy: string;
  children: ReactNode;
}) {
  return (
    <section className="landing-reveal grid gap-5 md:grid-cols-2 md:items-center md:gap-10" aria-label={title}>
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-serif text-2xl text-muted-foreground italic">{index}</span>
          <StatusPill status={status} />
        </div>
        <h3 className="mt-3 font-serif text-3xl leading-tight italic sm:text-4xl">{title}</h3>
        <p className="mt-3 max-w-md leading-relaxed text-muted-foreground">{copy}</p>
      </div>
      <div className="min-h-[280px] rounded-2xl border border-white/10 bg-card p-4 sm:min-h-[300px] sm:p-5" aria-hidden>
        {children}
      </div>
    </section>
  );
}

/** A CSS-drawn slab stand-in — no image, no layout shift. */
function SlabCard({ name, grade, price }: { name: string; grade: string; price: string }) {
  return (
    <div className="w-full max-w-[280px] rounded-xl border border-white/15 bg-[#1c1814] p-3 shadow-xl">
      <div className="flex items-center justify-between gap-2">
        <span className="rounded-md bg-[#f0e2c8] px-2 py-0.5 text-[11px] font-bold tracking-wide text-[#231c14] uppercase">
          {grade}
        </span>
        <span className="text-xs text-muted-foreground">Charsi listing</span>
      </div>
      <div className="mt-3 flex h-36 items-end rounded-lg bg-gradient-to-br from-[#3a2f1e] via-[#6b4d1f] to-[#14110e] p-3">
        <span className="font-serif text-lg leading-tight text-[#f3ecdf] italic">{name}</span>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-lg font-semibold">{price}</span>
        <span className="rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground">Buy</span>
      </div>
    </div>
  );
}

function DiscordMessage({ author, channel, children }: { author: string; channel: string; children: ReactNode }) {
  return (
    <div className="w-full max-w-[320px] rounded-xl border border-white/10 bg-[#1e1f22] p-3 text-left shadow-xl">
      <div className="flex items-center gap-2 text-xs text-white/60">
        <span className="flex size-6 items-center justify-center rounded-full bg-[#5865f2] text-[11px] font-bold text-white">
          {author.slice(0, 1).toUpperCase()}
        </span>
        <span className="font-semibold text-white/90">{author}</span>
        <span>#{channel}</span>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-white/90">{children}</p>
    </div>
  );
}

/** A tiny four-point star that twinkles — pure SVG + CSS, transform and
 *  opacity only, so it stays cheap on phones. Staggered durations and
 *  delays keep the twinkles from syncing into a blink. */
function Sparkle({
  size = 16,
  className = "",
  style,
}: {
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      className={`landing-sparkle pointer-events-none absolute ${className}`}
      style={style}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden
    >
      <path d="M12 2 L14.5 9.5 L22 12 L14.5 14.5 L12 22 L9.5 14.5 L2 12 L9.5 9.5 Z" />
    </svg>
  );
}

function HeroVisual() {
  return (
    <div
      className="landing-float relative mx-auto flex min-h-[320px] w-full max-w-[560px] items-center justify-center sm:min-h-[360px]"
      aria-hidden
    >
      <Sparkle size={16} className="top-[6%] left-[6%] text-[#f0e2c8]" style={{ animationDuration: "3.2s", animationDelay: "0s" }} />
      <Sparkle size={12} className="top-[14%] right-[8%] text-white/70" style={{ animationDuration: "2.8s", animationDelay: "1.1s" }} />
      <Sparkle size={14} className="bottom-[20%] left-[2%] text-[#f0e2c8]/80" style={{ animationDuration: "3.8s", animationDelay: "0.6s" }} />
      <Sparkle size={18} className="right-[4%] bottom-[6%] text-[#f0e2c8]" style={{ animationDuration: "3.4s", animationDelay: "1.8s" }} />
      <Sparkle size={10} className="top-[44%] left-[12%] text-white/60" style={{ animationDuration: "2.6s", animationDelay: "2.2s" }} />
      <div className="landing-hero-message absolute inset-x-0 flex flex-col items-center gap-3">
        <DiscordMessage author="harapenyo" channel="buy-sell-trade">
          FS: Karen&rsquo;s Umbreon PSA 8, Japanese VS. Clean copy, front + back photos in thread. $3,697 OBO.
        </DiscordMessage>
        <span className="rounded-full border border-white/15 bg-black/40 px-3 py-1 text-xs text-muted-foreground">
          a post in #buy-sell-trade
        </span>
      </div>
      <div className="landing-hero-arrow absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/15 bg-[#14110e] px-3 py-1.5 text-xs font-medium text-[#f0e2c8] shadow-lg">
        Charsi reads it ↓
      </div>
      <div className="landing-hero-listing absolute inset-x-0 flex flex-col items-center gap-3">
        <SlabCard name="Karen's Umbreon" grade="PSA 8" price="$3,697" />
        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 text-xs text-emerald-300">
          draft listing created — ready to claim
        </span>
      </div>
    </div>
  );
}

function PriceAnswerVisual() {
  const sales = [
    { date: "Dec 18", price: "$3,450" },
    { date: "Dec 15", price: "$3,697" },
    { date: "Dec 12", price: "$3,300" },
  ];
  return (
    <div className="flex h-full flex-col justify-center gap-3">
      <div className="max-w-[85%] self-start rounded-2xl rounded-bl-sm border border-white/10 bg-[#1e1f22] px-3 py-2 text-sm">
        <span className="font-semibold text-[#b5bac1]">you</span>
        <p className="text-white/90">/lastsold Karen&rsquo;s Umbreon PSA 8</p>
      </div>
      <div className="max-w-[95%] self-end rounded-2xl rounded-br-sm border border-[#5865f2]/40 bg-[#5865f2]/15 px-3 py-3 text-sm">
        <div className="flex items-center gap-2">
          <span className="flex size-5 items-center justify-center rounded-full bg-[#5865f2] text-[10px] font-bold text-white">C</span>
          <span className="font-semibold text-white/90">Charsi</span>
          <span className="text-xs text-muted-foreground">bot</span>
        </div>
        <p className="mt-2 font-medium text-white/90">Karen&rsquo;s Umbreon · PSA 8 — recent sales</p>
        <ul className="mt-2 space-y-1 text-white/80">
          {sales.map((sale) => (
            <li key={sale.date} className="flex justify-between gap-6 border-b border-white/10 pb-1 last:border-0 last:pb-0">
              <span>{sale.date}</span>
              <span className="font-medium">{sale.price}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-white/90">
          Median <span className="font-semibold">$3,450</span> · trending up
        </p>
        <p className="mt-1 text-xs text-muted-foreground">Example comps — live answers use real eBay sold listings.</p>
      </div>
    </div>
  );
}

function DigestVisual() {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="landing-digest w-full max-w-[340px] rounded-2xl border border-white/10 bg-[#1c1814] p-4 shadow-xl">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Weekly digest · arrives in Discord</p>
        <h4 className="mt-2 font-serif text-2xl italic">This week in LowPopping</h4>
        <ul className="mt-3 space-y-2.5 text-sm leading-relaxed">
          <li className="flex gap-2">
            <span aria-hidden>✦</span>
            <span>
              <strong>First ever:</strong> a Gold Star Rayquaza PSA 10 was posted in this server.
            </span>
          </li>
          <li className="flex gap-2">
            <span aria-hidden>✦</span>
            <span>
              <strong>Top sale:</strong> Karen&rsquo;s Umbreon PSA 8 sold for $3,450.
            </span>
          </li>
          <li className="flex gap-2">
            <span aria-hidden>✦</span>
            <span>
              <strong>Worth a read:</strong> the &ldquo;is this print run real?&rdquo; thread in #general.
            </span>
          </li>
        </ul>
        <p className="mt-3 border-t border-white/10 pt-2 text-xs text-muted-foreground">
          Daily, weekly, monthly — the whole server, not just buy / sell.
        </p>
      </div>
    </div>
  );
}

function CheckoutVisual() {
  const steps = [
    { label: "Buyer taps Buy in Discord", delay: "0s" },
    { label: "Secure checkout, in the same place", delay: "1.6s" },
    { label: "Payment confirmed · seller gets a DM", delay: "3.2s" },
  ];
  return (
    <div className="flex h-full flex-col items-stretch justify-center gap-3">
      {steps.map((step, index) => (
        <div
          key={step.label}
          className="landing-step flex items-center gap-3 rounded-xl border border-white/10 bg-[#1c1814] px-4 py-3"
          style={{ animationDelay: step.delay }}
        >
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">
            {index + 1}
          </span>
          <span className="text-sm font-medium">{step.label}</span>
          {index === 2 ? <span className="ml-auto text-emerald-300" aria-hidden>✓</span> : null}
        </div>
      ))}
      <p className="text-center text-xs text-muted-foreground">Payments run in Stripe test mode while the marketplace is in beta.</p>
    </div>
  );
}

function NetworkVisual() {
  const servers = [
    { name: "LowPopping", tag: "Pokémon", delay: "0s" },
    { name: "Mana Vault", tag: "Magic", delay: "0.7s" },
    { name: "Duel Hall", tag: "Yu-Gi-Oh!", delay: "1.4s" },
    { name: "Gold Room", tag: "Bullion", delay: "2.1s" },
    { name: "Attic Finds", tag: "Vintage", delay: "2.8s" },
    { name: "Rookie Cards", tag: "Sports", delay: "3.5s" },
  ];
  return (
    <div className="flex h-full flex-col justify-center gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {servers.map((server) => (
          <div
            key={server.name}
            className="landing-node rounded-xl border border-white/10 bg-[#1c1814] p-3"
            style={{ animationDelay: server.delay }}
          >
            <span className="block size-2 rounded-full bg-emerald-400" aria-hidden />
            <p className="mt-2 text-sm font-semibold">{server.name}</p>
            <p className="text-xs text-muted-foreground">{server.tag}</p>
          </div>
        ))}
      </div>
      <p className="text-center text-sm text-muted-foreground">
        Six storefronts, one marketplace — search one server, or all of them.
      </p>
    </div>
  );
}

const HOW_STEPS = [
  {
    title: "Add Charsi to your server",
    copy: "The server owner signs up, picks the server's categories — Pokémon, Magic, Yu-Gi-Oh!, and more — and authorizes the bot.",
  },
  {
    title: "The bot starts listening",
    copy: "It reads the sell / trade channels you opt in, drafts listings from posts, and answers price and listing commands.",
  },
  {
    title: "Members trade where they already are",
    copy: "Listings get claimed on first sign-in, buyers search across the network, and the weekly digest keeps everyone caught up.",
  },
];

export function LandingPage() {
  const rootRef = useReveal();
  // Auth-aware CTAs (§28): the landing lives at /about for everyone —
  // signed-in users must never see a "Sign in with Discord" button
  // while signed in. Until the session is known the sign-in CTA still
  // renders (same as the header's loading state), so the signed-out
  // first paint is unchanged.
  const { me, known } = useMe();
  const signedIn = known && me?.user != null;
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div ref={rootRef} className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#14110e]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/" className="font-serif text-3xl leading-none italic tracking-tight">
            Charsi
          </Link>
          {/* Desktop CTAs (§38.1): hidden below md so the mobile header is
              one row — the hero below carries both CTAs, so nothing is
              lost by moving the header's copies into the menu. */}
          <div className="hidden items-center gap-2 md:flex">
            <Link
              href={JOIN_HREF}
              className="inline-flex h-9 items-center rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground"
            >
              Add Charsi to your server
            </Link>
            {signedIn ? (
              <Link
                href="/"
                className="inline-flex h-9 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10"
              >
                Go to your Desk
              </Link>
            ) : (
              <Link
                href={SIGNIN_HREF}
                className="inline-flex h-9 items-center rounded-full border border-white/15 px-3 text-sm hover:bg-white/10"
              >
                Sign in with Discord
              </Link>
            )}
          </div>
          {/* Mobile hamburger pill (Dan, Dec 25): bars that animate into
              an X when open, not the word "Menu" — same treatment as the
              site header. Bar centers sit 5px apart (2px bar + 3px gap). */}
          <button
            type="button"
            className="inline-flex h-8 items-center rounded-full border border-white/15 px-3 hover:bg-white/10 md:hidden"
            aria-label={menuOpen ? "Close menu" : "Menu"}
            aria-expanded={menuOpen}
            aria-controls="landing-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span className="flex flex-col items-center gap-[3px]" aria-hidden>
              <span className={`block h-[2px] w-5 rounded bg-[#f3ecdf] transition-all duration-200 ${menuOpen ? "translate-y-[5px] rotate-45" : ""}`} />
              <span className={`block h-[2px] w-5 rounded bg-[#f3ecdf] transition-all duration-200 ${menuOpen ? "opacity-0" : ""}`} />
              <span className={`block h-[2px] w-5 rounded bg-[#f3ecdf] transition-all duration-200 ${menuOpen ? "-translate-y-[5px] -rotate-45" : ""}`} />
            </span>
          </button>
          {menuOpen ? (
            <div id="landing-menu" className="absolute inset-x-0 top-full z-40 flex max-h-[calc(100dvh-var(--site-header-height,9rem))] flex-col items-start gap-1 overflow-y-auto rounded-b-2xl border border-white/15 bg-[#2e2620] px-4 pt-3 pb-3 shadow-2xl shadow-black/60 md:hidden" onClick={() => setMenuOpen(false)}>
              {/* Mobile menu panel (Dec 25 contrast fix): a distinct
                  surface, not the page background — same treatment as the
                  site menu. The old bg-[#14110e] matched the page, so the
                  panel had no visible edge and the hero's "See the tour"
                  pill half-covered under it looked clipped instead of
                  covered. max-h caps the panel at the viewport (it only
                  holds two items today, but it must never outgrow the
                  screen). */}
              <Link
                href={JOIN_HREF}
                className="inline-flex h-9 w-full items-center rounded-lg bg-primary px-2 text-sm font-medium text-primary-foreground"
              >
                Add Charsi to your server
              </Link>
              {signedIn ? (
                <Link href="/" className="inline-flex h-9 w-full items-center rounded-lg px-2 text-sm text-[#f3ecdf] hover:bg-white/10">
                  Go to your Desk
                </Link>
              ) : (
                <Link href={SIGNIN_HREF} className="inline-flex h-9 w-full items-center rounded-lg px-2 text-sm text-[#f3ecdf] hover:bg-white/10">
                  Sign in with Discord
                </Link>
              )}
            </div>
          ) : null}
        </div>
      </header>

      <main>
        <section className="mx-auto max-w-[1200px] px-4 pt-12 pb-10 sm:pt-16">
          <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
            For Discord servers that trade cards
          </p>
          <h1 className="mt-4 max-w-2xl font-serif text-5xl leading-[1.05] italic sm:text-6xl">
            Turning Discord into a marketplace.
          </h1>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted-foreground">
            Charsi reads the buy / sell / trade posts your server already makes, turns them into real listings, and lets
            members search, price, and check out — without leaving Discord.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Link
              href={JOIN_HREF}
              className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-6 text-base font-medium text-primary-foreground"
            >
              <AnvilIcon className="size-5 shrink-0" /> Add Charsi to your server
            </Link>
            {/* Try the Desk needs no sign-in (Dec 25, Dan): the Desk is
                the front door for everyone, so the hero offers it
                directly. Signing in is still offered in the header, the
                menu, and the closing CTA — saving to a collection or
                wishlist is what needs an account, not trying the Desk. */}
            <Link
              href="/"
              className="inline-flex h-11 items-center rounded-full border border-white/15 px-6 text-base hover:bg-white/10"
            >
              Try the Desk
            </Link>
            <Link
              href="#tour"
              className="inline-flex h-11 items-center rounded-full border border-white/15 px-6 text-base hover:bg-white/10"
            >
              See the tour
            </Link>
          </div>
          <p className="mt-4 text-sm text-muted-foreground">Free 30-day pilot for server owners · Then $19/mo + 2% per sale, paid by the seller</p>
          <div className="mt-10">
            <HeroVisual />
            <p className="sr-only">
              A Discord post offering Karen&rsquo;s Umbreon PSA 8 for $3,697 becomes a Charsi marketplace listing.
            </p>
          </div>
        </section>

        <section id="tour" className="mx-auto max-w-[1200px] space-y-16 px-4 py-10 sm:space-y-24 sm:py-16">
          <div className="landing-reveal">
            <h2 className="max-w-xl font-serif text-4xl leading-tight italic sm:text-5xl">The whole idea, in five scenes.</h2>
            <p className="mt-3 max-w-xl leading-relaxed text-muted-foreground">
              Every scene below is real product behavior — the same flows the bot already runs, or the ones landing next.
            </p>
          </div>

          <Scene
            index="01"
            status="live"
            title="A post becomes a listing"
            copy="Someone posts a card for sale in #buy-sell-trade. Charsi reads the post, pulls the card, and drafts a marketplace listing — photos, price, seller — ready for the seller to claim on first sign-in."
          >
            <div className="flex h-full flex-col items-center justify-center gap-4">
              <DiscordMessage author="harapenyo" channel="buy-sell-trade">
                FS: Karen&rsquo;s Umbreon PSA 8, Japanese VS. Clean copy, front + back photos in thread. $3,697 OBO.
              </DiscordMessage>
              <span className="text-muted-foreground" aria-hidden>↓</span>
              <SlabCard name="Karen's Umbreon" grade="PSA 8" price="$3,697" />
            </div>
          </Scene>

          <Scene
            index="02"
            status="live"
            title="Ask the bot, get real comps"
            copy="Type /lastsold in Discord and the bot answers with recent sales, the median by grade, and the trend at a glance — from real sold listings, not a guess. The same digestible view Alt and PriceCharting set the bar for."
          >
            <PriceAnswerVisual />
          </Scene>

          <Scene
            index="03"
            status="rolling"
            title="The week, in one digest"
            copy="Daily, weekly, and monthly, Charsi sends a short digest of what happened in your server — the notable sales, the firsts, the threads worth reading — so nobody has to scroll message by message."
          >
            <DigestVisual />
          </Scene>

          <Scene
            index="04"
            status="live"
            title="Checkout without leaving Discord"
            copy="A buyer taps Buy on a listing in Discord, checks out, and the seller gets a DM. Payment, payout, and the handoff all happen in one place."
          >
            <CheckoutVisual />
          </Scene>

          <Scene
            index="05"
            status="rolling"
            title="One marketplace, every server"
            copy="Every server in the network is a storefront on one marketplace. Search the server you're in, or widen it to all of them — a Magic card doesn't drown in Pokémon servers unless you ask for everything."
          >
            <NetworkVisual />
          </Scene>
        </section>

        <section className="mx-auto max-w-[1200px] px-4 py-10 sm:py-16">
          <h2 className="landing-reveal font-serif text-4xl leading-tight italic sm:text-5xl">How it works</h2>
          <ol className="mt-8 grid gap-4 sm:grid-cols-3">
            {HOW_STEPS.map((step, index) => (
              <li key={step.title} className="landing-reveal rounded-2xl border border-white/10 bg-card p-5">
                <span className="font-serif text-2xl text-muted-foreground italic">{`0${index + 1}`}</span>
                <h3 className="mt-3 text-lg font-semibold">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.copy}</p>
              </li>
            ))}
          </ol>
          <div className="landing-reveal mt-8 rounded-2xl border border-white/10 bg-card p-5 sm:flex sm:items-center sm:justify-between sm:gap-6">
            <p className="leading-relaxed">
              <strong>Free 30-day pilot</strong>, then <strong>$19/mo + 2% per sale</strong>, paid by the seller, plus Stripe
              ~2.9% + 30¢ — about 5% total on a sale (on $100, about $3.20 Stripe + $2.00 Charsi = ~$5.20). The server owner
              pays only the $19/mo subscription. Members use the site free, and paid perks come later.
            </p>
            <Link
              href={JOIN_HREF}
              className="mt-4 inline-flex h-11 shrink-0 items-center rounded-full bg-primary px-6 text-base font-medium text-primary-foreground sm:mt-0"
            >
              Add Charsi to your server
            </Link>
          </div>
        </section>

        <section className="relative mx-auto max-w-[1200px] px-4 pt-6 pb-16 text-center sm:pb-24">
          <Sparkle size={16} className="top-[2%] left-[10%] hidden text-[#f0e2c8] sm:block" style={{ animationDuration: "3.4s", animationDelay: "0.4s" }} />
          <Sparkle size={12} className="top-[8%] right-[12%] hidden text-white/70 sm:block" style={{ animationDuration: "2.9s", animationDelay: "1.5s" }} />
          <Sparkle size={14} className="top-[22%] left-[20%] hidden text-[#f0e2c8]/80 md:block" style={{ animationDuration: "3.7s", animationDelay: "2.1s" }} />
          <h2 className="landing-reveal mx-auto max-w-2xl font-serif text-4xl leading-tight italic sm:text-5xl">
            Turn your server into a marketplace.
          </h2>
          <p className="landing-reveal mx-auto mt-4 max-w-xl leading-relaxed text-muted-foreground">
            Your members are already trading in Discord. Give them search, real prices, digests, and checkout — and give
            your server a storefront on the network.
          </p>
          <div className="landing-reveal mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link
              href={JOIN_HREF}
              className="inline-flex h-12 items-center rounded-full bg-primary px-8 text-base font-medium text-primary-foreground"
            >
              Add Charsi to your server
            </Link>
            {signedIn ? (
              <Link
                href="/"
                className="inline-flex h-12 items-center rounded-full border border-white/15 px-8 text-base hover:bg-white/10"
              >
                Go to your Desk
              </Link>
            ) : (
              <Link
                href={SIGNIN_HREF}
                className="inline-flex h-12 items-center rounded-full border border-white/15 px-8 text-base hover:bg-white/10"
              >
                Sign in with Discord
              </Link>
            )}
          </div>
          <p className="mx-auto mt-10 max-w-xl text-xs leading-relaxed text-muted-foreground">
            Tour scenes follow the Charsi feature set. Scenes marked &ldquo;Live in beta&rdquo; run in the test server
            today; &ldquo;Rolling out&rdquo; scenes land with the slices behind this page. Example prices are illustrative,
            not live comps.
          </p>
        </section>
      </main>
    </div>
  );
}
