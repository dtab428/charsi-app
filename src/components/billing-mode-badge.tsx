import type { StripeStatus } from "@/lib/stripe";

/**
 * The subtle mode flag for billing surfaces (Dec 25, 2026 — Dan: in
 * test mode there should be NO "unavailable / unconfigured" language
 * on the page; show test mode subtly instead, so the page layout
 * matches production and he can judge the real experience).
 *
 * Test mode: a small red TEST MODE pill. Pre-launch production (no
 * live keys yet): a neutral PRE-LAUNCH pill in the same spot. Live:
 * nothing — the page is the real thing. Pair with a red border on
 * the billing card in test mode; never a paragraph.
 */
export function BillingModeBadge({ stripe }: { stripe: StripeStatus }) {
  if (stripe === "test") {
    return (
      <span className="shrink-0 rounded-full border border-red-400/70 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-300">
        Test mode
      </span>
    );
  }
  if (stripe === "unconfigured" || stripe === "mismatched") {
    return (
      <span className="shrink-0 rounded-full border border-white/25 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#b3a694]">
        Pre-launch
      </span>
    );
  }
  return null;
}
