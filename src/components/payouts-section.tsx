"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ExternalLink, Landmark, RefreshCw } from "lucide-react";
import type { OnboardingStatus } from "@/lib/connect";

export type PayoutsState = {
  status: OnboardingStatus;
  chargesEnabled: boolean;
  payoutsEnabled: boolean;
  detailsSubmitted: boolean;
  bankLast4: string | null;
};

/**
 * The Payouts section on the account page (design Q2): Stripe Connect
 * Express onboarding, status, and the Express dashboard link.
 *
 * States: not set up → "Connect your bank to get paid" (starts the
 * hosted Stripe onboarding); incomplete → "Finish payout setup";
 * pending → Stripe is reviewing identity; ready → bank last-4 and a
 * dashboard link. You can list cards before setup finishes — you just
 * can't be paid until it's ready. Bank and identity details live in
 * Stripe; Charsi never sees them.
 */
export function PayoutsSection({ initial, notice }: { initial: PayoutsState | null; notice: string | null }) {
  const [state, setState] = useState<PayoutsState | null>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function startOnboarding() {
    setBusy(true);
    setError(null);
    const response = await fetch("/api/stripe/connect/onboard", { method: "POST" });
    const payload = (await response.json()) as { url?: string; error?: string };
    if (!response.ok || !payload.url) {
      setError(payload.error ?? "Payout setup couldn’t start.");
      setBusy(false);
      return;
    }
    window.location.href = payload.url;
  }

  async function openDashboard() {
    setBusy(true);
    setError(null);
    const response = await fetch("/api/stripe/connect/dashboard", { method: "POST" });
    const payload = (await response.json()) as { url?: string; error?: string };
    if (!response.ok || !payload.url) {
      setError(payload.error ?? "The payout dashboard couldn’t open.");
      setBusy(false);
      return;
    }
    window.location.href = payload.url;
  }

  async function refreshStatus() {
    setBusy(true);
    setError(null);
    const response = await fetch("/api/stripe/connect/status");
    const payload = (await response.json()) as (PayoutsState & { error?: string }) | null;
    if (!response.ok || !payload || payload.error) {
      setError(payload?.error ?? "The payout status couldn’t load.");
      setBusy(false);
      return;
    }
    setState(payload);
    setBusy(false);
  }

  const status = state?.status ?? "not_started";
  return (
    <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Payouts</h3>
      <p className="text-sm text-[#b3a694]">
        Get paid for your sales. Stripe handles your bank details and identity check — Charsi never sees them. You can list cards before setup
        finishes; you just can’t be paid until it’s ready.
      </p>
      {notice ? <p className="mt-2 text-sm text-[#ecd0ab]">{notice}</p> : null}
      <div className="mt-3 flex flex-col items-start gap-2">
        {status === "ready" ? (
          <>
            <p className="text-sm text-[#f3ecdf]">
              Payouts ready{state?.bankLast4 ? ` · bank ••${state.bankLast4}` : ""} — Stripe pays out on its normal 2-day schedule.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={() => void openDashboard()}>
                <ExternalLink className="size-4 shrink-0" aria-hidden />
                {busy ? "Opening…" : "Open payout dashboard"}
              </Button>
              <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={() => void refreshStatus()}>
                <RefreshCw className="size-4 shrink-0" aria-hidden />
                Refresh status
              </Button>
            </div>
          </>
        ) : status === "pending" ? (
          <>
            <p className="text-sm text-[#f3ecdf]">Verification in progress — payouts unlock when Stripe approves your identity.</p>
            <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={() => void refreshStatus()}>
              <RefreshCw className="size-4 shrink-0" aria-hidden />
              {busy ? "Checking…" : "Refresh status"}
            </Button>
          </>
        ) : (
          <>
            <p className="text-sm text-[#f3ecdf]">
              {status === "incomplete" ? "Payout setup isn’t finished yet." : "Payouts aren’t set up yet."}
            </p>
            <Button type="button" size="sm" className="gap-1.5" disabled={busy} onClick={() => void startOnboarding()}>
              <Landmark className="size-4 shrink-0" aria-hidden />
              {busy ? "Opening Stripe…" : status === "incomplete" ? "Finish payout setup" : "Connect your bank to get paid"}
            </Button>
          </>
        )}
        {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}
      </div>
    </section>
  );
}
