import type { Metadata } from "next";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { PayoutsSection } from "@/components/payouts-section";
import { getBankLast4, getConnectAccount, refreshConnectAccount } from "@/lib/connect";
import { DatabaseUnavailableError } from "@/lib/db";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Payouts · Charsi" };

const PAYOUT_NOTICES: Record<string, string> = {
  done: "Thanks — payout setup is complete on Stripe’s side. We just checked with Stripe, so the status below is current.",
  refresh: "You left payout setup part-way — use the button below to pick up where you left off.",
};

/**
 * Payouts settings, moved out of /account (IA restructure slice 2):
 * the Payouts section (§4) — Stripe Connect onboarding + status — now
 * lives here as its own page. Same component, same store, same copy;
 * only the route changed. /account keeps a one-line summary row that
 * links here, and Seller Dashboard links here too.
 */
export default async function PayoutsSettingsPage({ searchParams }: { searchParams?: Promise<{ payouts?: string }> }) {
  const user = await currentUser();
  const { payouts } = (await searchParams) ?? {};

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Payouts</h1>
          <p className="mt-2 text-sm text-[#b3a694]">Get paid for your sales — connect your bank through Stripe.</p>
        </div>
        <AccountTabs current="settings" />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your payout setup.</p>
            <SignInButton />
          </div>
        ) : (
          <PayoutsSettingsBody userId={user.id} payoutsNotice={payouts ? (PAYOUT_NOTICES[payouts] ?? null) : null} payoutsParam={payouts ?? null} />
        )}
      </main>
    </div>
  );
}

async function PayoutsSettingsBody({ userId, payoutsNotice, payoutsParam }: { userId: string; payoutsNotice: string | null; payoutsParam: string | null }) {
  // Payouts (migration 009): reads as "not set up" when the table isn't
  // there yet, never an error page.
  //
  // The "didn't save" fix (Dan Dec 25, 2026): the section used to render
  // only from the cached connect_accounts row, which is updated by the
  // account.updated webhook or the manual Refresh button — so after
  // finishing Stripe's hosted onboarding and landing back on
  // /account/payouts?payouts=done, the page still said "Payout setup isn't
  // finished yet" and looked like nothing saved. On that landing (and
  // on ?payouts=refresh) the flags are now re-read from Stripe first,
  // so the section shows the true state immediately. refreshConnectAccount
  // never throws for a Stripe failure — it returns the cached row.
  let payoutsInitial = null as React.ComponentProps<typeof PayoutsSection>["initial"];
  try {
    const connect =
      payoutsParam === "done" || payoutsParam === "refresh"
        ? await refreshConnectAccount(userId).catch(() => getConnectAccount(userId))
        : await getConnectAccount(userId);
    if (connect) {
      const bankLast4 = connect.onboardingStatus === "ready" ? await getBankLast4(userId) : null;
      payoutsInitial = {
        status: connect.onboardingStatus,
        chargesEnabled: connect.chargesEnabled,
        payoutsEnabled: connect.payoutsEnabled,
        detailsSubmitted: connect.detailsSubmitted,
        bankLast4,
      };
    }
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }

  return <PayoutsSection initial={payoutsInitial} notice={payoutsNotice} />;
}
