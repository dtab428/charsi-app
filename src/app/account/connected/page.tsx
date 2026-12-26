import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { AccountTabs } from "@/components/account-tabs";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/tooltip";
import { BadgeCheck, Plus, Unlink } from "lucide-react";
import { DatabaseUnavailableError } from "@/lib/db";
import { connectAccount, getConnectedAccount, listConnectedAccounts, SOCIAL_PROVIDERS, unlinkAccount, verifyAccount, type SocialProvider } from "@/lib/social-accounts";
import { currentUser } from "@/lib/session";
import { CTA_LINK_CLASS } from "@/lib/cta-link";

export const metadata: Metadata = { title: "Connected accounts · Charsi" };

const SOCIAL_NOTICES: Record<string, string> = {
  connected: "Connected — post the claim code on that account, then hit Verify.",
  verified: "Verified. Charsi now knows that account is yours.",
  "needs-review": "Charsi can't check that platform itself yet — your claim goes to Dan for review.",
  "code-not-found": "The claim code isn't in your profile description yet — add it, then try again.",
  "not-found": "Charsi couldn't find that account on the platform — check the handle.",
  "needs-key": "Reddit verification needs the Reddit app connected first — until then, Dan reviews your claim.",
  unlinked: "Account unlinked.",
  invalid: "That doesn't look like a handle for that platform.",
  taken: "That account is already connected to another Charsi user — if it is yours, talk to Dan.",
  error: "Connected accounts need the database update (migration 046) before they can be saved.",
};

/**
 * Connected accounts, moved out of /account (IA restructure slice 3):
 * the §6 section — link Reddit/Instagram/X/Facebook/eBay, the
 * verification flow, and the claim queue — now lives here as its own
 * page. Same stores, same actions, same copy; only the route changed.
 * The claim queue is a visible subsection here, not a link buried in
 * body text. /account keeps a one-line summary row that links here.
 */
export default async function ConnectedAccountsPage({ searchParams }: { searchParams?: Promise<{ socials?: string }> }) {
  const user = await currentUser();
  const { socials } = (await searchParams) ?? {};

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">
            Connected accounts{" "}
            {/* IA slice 5 (§4.4): the verification explainer lives in this
                tooltip on the page heading — same wording, one tap away. */}
            <Tooltip label="How verification works">
              No passwords, no OAuth tokens — Charsi never asks for your login. Verification is a code you post publicly on that account.
            </Tooltip>
          </h1>
          <p className="mt-2 text-sm text-[#b3a694]">Link the accounts you sell under, so Charsi knows a post is yours.</p>
        </div>
        <AccountTabs current="settings" />
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to see your connected accounts.</p>
            <SignInButton />
          </div>
        ) : (
          <ConnectedAccountsBody userId={user.id} socialsNotice={socials ? (SOCIAL_NOTICES[socials] ?? null) : null} />
        )}
      </main>
    </div>
  );
}

/** Connect a social account (spec §36.2): handle + claim code issued, verification is the next step. */
async function connectSocialAccount(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/connected?socials=error");
  const provider = String(formData.get("provider") ?? "");
  const handle = String(formData.get("handle") ?? "");
  if (!SOCIAL_PROVIDERS.some((p) => p.id === provider) || !handle) redirect("/account/connected?socials=invalid");
  try {
    const result = await connectAccount(user.id, provider as SocialProvider, handle);
    if ("error" in result) {
      redirect(`/account/connected?socials=${result.error.includes("another Charsi user") ? "taken" : result.error.includes("migration 046") ? "error" : "invalid"}`);
    }
    redirect("/account/connected?socials=connected");
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account/connected?socials=error");
    throw error;
  }
}

/** Verify a connected account: checks the claim code where a public read exists. */
async function verifySocialAccount(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/connected?socials=error");
  const provider = String(formData.get("provider") ?? "");
  const handle = String(formData.get("handle") ?? "");
  if (!SOCIAL_PROVIDERS.some((p) => p.id === provider) || !handle) redirect("/account/connected?socials=invalid");
  try {
    const account = await getConnectedAccount(user.id, provider as SocialProvider, handle);
    if (!account) redirect("/account/connected?socials=error");
    const result = await verifyAccount(user.id, account.id);
    if ("error" in result) redirect(`/account/connected?socials=${result.reason ?? "error"}`);
    redirect("/account/connected?socials=verified");
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account/connected?socials=error");
    throw error;
  }
}

/** Unlink one of the caller's own connected accounts. */
async function unlinkSocialAccount(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/account/connected?socials=error");
  const provider = String(formData.get("provider") ?? "");
  const handle = String(formData.get("handle") ?? "");
  if (!SOCIAL_PROVIDERS.some((p) => p.id === provider) || !handle) redirect("/account/connected?socials=invalid");
  try {
    const account = await getConnectedAccount(user.id, provider as SocialProvider, handle);
    if (!account) redirect("/account/connected?socials=error");
    const removed = await unlinkAccount(user.id, account.id);
    redirect(`/account/connected?socials=${removed ? "unlinked" : "error"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/account/connected?socials=error");
    throw error;
  }
}

async function ConnectedAccountsBody({ userId, socialsNotice }: { userId: string; socialsNotice: string | null }) {
  // Spec §36.2: connected social accounts. Empty until migration 046
  // is applied — never an error page.
  let connectedAccounts: Awaited<ReturnType<typeof listConnectedAccounts>> = [];
  try {
    connectedAccounts = await listConnectedAccounts(userId);
  } catch (error) {
    if (!(error instanceof DatabaseUnavailableError)) throw error;
  }

  return (
    <div className="flex flex-col gap-6">
      <section id="connected-accounts" className="scroll-mt-6 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Connected accounts</h3>
        <p className="text-sm text-[#b3a694]">
          Link the accounts you sell under — Reddit, Instagram, X, Facebook, eBay. When Charsi spots one of your posts on those places, it
          can become a draft listing under your account. Posts from sellers who aren&apos;t on Charsi never become listings — they sit in the
          claim queue until the seller claims them.
        </p>
        {socialsNotice ? <p className="mt-2 text-sm text-[#ecd0ab]">{socialsNotice}</p> : null}
        {connectedAccounts.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-3">
            {connectedAccounts.map((account) => (
              <li key={account.id} className="flex flex-col gap-2 rounded-xl border border-white/10 p-3">
                <p className="text-sm text-[#f3ecdf]">
                  {SOCIAL_PROVIDERS.find((p) => p.id === account.provider)?.label ?? account.provider} · {account.displayHandle}{" "}
                  <span className="text-[#b3a694]">— {account.status === "verified" ? "verified" : account.status === "failed" ? "check failed" : "pending verification"}</span>
                </p>
                {account.status !== "verified" ? (
                  <>
                    <p className="text-sm text-[#b3a694]">
                      Post this code where that account can be checked ({SOCIAL_PROVIDERS.find((p) => p.id === account.provider)?.verifyNote}), then hit Verify.
                    </p>
                    <p className="text-sm font-mono text-[#ecd0ab]">{account.claimCode}</p>
                    <div className="flex flex-wrap gap-2">
                      <form action={verifySocialAccount}>
                        <input type="hidden" name="provider" value={account.provider} />
                        <input type="hidden" name="handle" value={account.handle} />
                        <Button type="submit"><BadgeCheck className="size-4 shrink-0" aria-hidden />Verify</Button>
                      </form>
                      <form action={unlinkSocialAccount}>
                        <input type="hidden" name="provider" value={account.provider} />
                        <input type="hidden" name="handle" value={account.handle} />
                        <Button type="submit" variant="secondary"><Unlink className="size-4 shrink-0" aria-hidden />Unlink</Button>
                      </form>
                    </div>
                  </>
                ) : (
                  <form action={unlinkSocialAccount}>
                    <input type="hidden" name="provider" value={account.provider} />
                    <input type="hidden" name="handle" value={account.handle} />
                    <Button type="submit" variant="secondary"><Unlink className="size-4 shrink-0" aria-hidden />Unlink</Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[#b3a694]">No accounts connected yet.</p>
        )}
        <form action={connectSocialAccount} className="mt-3 flex flex-col items-start gap-3">
          <div className="flex w-full max-w-sm flex-col gap-2 sm:flex-row">
            <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
              Platform
              <select name="provider" defaultValue="reddit" className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]">
                {SOCIAL_PROVIDERS.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
              Handle
              <input
                type="text"
                name="handle"
                required
                placeholder="your handle"
                className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]"
              />
            </label>
          </div>
          <Button type="submit"><Plus className="size-4 shrink-0" aria-hidden />Connect account</Button>
        </form>
      </section>

      <section id="claim-queue" className="scroll-mt-6 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Claim queue</h3>
        <p className="text-sm text-[#b3a694]">
          Every post Charsi found for sale on Reddit, Instagram, X, Facebook, or eBay that isn&apos;t a listing yet. Nothing here is
          anyone&apos;s listing — a find becomes a draft only when the seller claims it. If one of them is yours, claim it once your
          account above is connected and verified.
        </p>
        <p className="mt-3 text-sm">
          <Link href="/claims" className={CTA_LINK_CLASS}>
            Open the claim queue →
          </Link>
        </p>
      </section>
    </div>
  );
}
