import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { Button } from "@/components/ui/button";
import { BadgeCheck, Check, Plus, Search, X } from "lucide-react";
import { DatabaseUnavailableError } from "@/lib/db";
import { listingPrice } from "@/lib/format";
import { currentUser } from "@/lib/session";
import { parseSocialUrl } from "@/lib/social-accounts";
import { CTA_LINK_CLASS, CTA_LINK_PRIMARY_CLASS } from "@/lib/cta-link";
import {
  claimFind,
  listClaimsForUser,
  listPendingReviewFinds,
  listUnclaimedFinds,
  reviewClaim,
  storeSocialFind,
  type SocialFind,
} from "@/lib/social-finds";
import { isAdminUserId } from "@/lib/social-accounts";

export const metadata: Metadata = { title: "Claim a listing · Charsi" };

const NOTICES: Record<string, string> = {
  claimed: "Claimed — your post is now a draft listing under your account. Review it and publish when it looks right.",
  review: "Claim sent to Dan for review — nothing was listed yet. You'll get a notification when he decides.",
  approved: "Claim approved — the draft is under the seller's account now.",
  denied: "Claim denied — the find is back in the queue.",
  dismissed: "Find dismissed.",
  submitted: "Thanks — that post is in the claim queue now. If it's yours, claim it once your account is connected and verified.",
  "already-there": "That post is already in the queue.",
  invalid: "That link isn't a post on X, Instagram, Reddit, Facebook or eBay. Paste the link to the post itself, not a profile.",
  error: "That didn't work right now — the claim queue needs the database update (migration 046) first.",
};

/**
 * The claim queue (spec §36.4): every post Charsi found for sale on
 * Instagram, X, Reddit, Facebook or eBay that isn't a listing yet.
 * Nothing here is anyone's listing — a find becomes a draft ONLY when
 * the seller claims it (verified match drafts at once, anything else
 * waits on Dan). The page also takes pasted links: the link-fed intake
 * for the sources with no automated collector yet.
 */
export default async function ClaimsPage({
  searchParams,
}: {
  searchParams?: Promise<{ notice?: string; handle?: string }>;
}) {
  const user = await currentUser();
  const params = (await searchParams) ?? {};
  const notice = params.notice ? (NOTICES[params.notice] ?? null) : null;
  const handle = params.handle?.trim() ?? "";

  if (!user) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Claim a listing</h1>
          <div className="flex flex-col items-start gap-3">
            <p className="text-sm text-[#b3a694]">Sign in with Discord to claim a post as your listing.</p>
            <Link href="/api/auth/discord" className={CTA_LINK_PRIMARY_CLASS}>
              Sign in with Discord
            </Link>
          </div>
        </main>
      </div>
    );
  }

  let claims: SocialFind[] = [];
  let queue: SocialFind[] = [];
  let pendingReview: SocialFind[] = [];
  let unconfigured = false;
  try {
    [claims, queue] = await Promise.all([listClaimsForUser(user.id), listUnclaimedFinds(50)]);
    if (isAdminUserId(user.id)) pendingReview = await listPendingReviewFinds();
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  const shownQueue = handle ? queue.filter((find) => find.authorHandle.toLowerCase() === handle.toLowerCase()) : queue;
  const isAdmin = isAdminUserId(user.id);

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Claim a listing</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Charsi finds cards for sale on Instagram, X, Reddit, Facebook and eBay. A find is never a listing on its own — if it&apos;s yours,
            claim it and it becomes a draft under your account. If the seller isn&apos;t on Charsi, the find waits here until they claim it.
            Connect your accounts from your{" "}
            <Link href="/account" className="text-[#ecd0ab] hover:underline">
              account settings
            </Link>
            .
          </p>
        </div>
        {notice ? <p className="text-sm text-[#ecd0ab]">{notice}</p> : null}
        {unconfigured ? (
          <p className="text-sm text-[#b3a694]">The claim queue lives in the database, which isn&apos;t configured yet.</p>
        ) : (
          <>
            <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
              <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Found a post? Add it</h3>
              <p className="text-sm text-[#b3a694]">
                Paste a link to a post selling a card — X, Instagram, Reddit, Facebook or eBay. It lands in the queue below, never as a listing.
              </p>
              <form action={submitSocialFind} className="mt-3 flex flex-col items-start gap-3">
                <label className="flex w-full max-w-lg flex-col gap-1 text-sm text-[#f3ecdf]">
                  Post link
                  <input
                    type="url"
                    name="url"
                    required
                    placeholder="https://x.com/…/status/…"
                    className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]"
                  />
                </label>
                <label className="flex w-full max-w-lg flex-col gap-1 text-sm text-[#f3ecdf]">
                  Seller&apos;s handle (if you know it)
                  <input
                    type="text"
                    name="authorHandle"
                    placeholder="u/some_user"
                    className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]"
                  />
                </label>
                <Button type="submit"><Plus className="size-4 shrink-0" aria-hidden />Add to the queue</Button>
              </form>
            </section>

            <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
              <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">The queue</h3>
              <form method="get" className="flex w-full max-w-sm gap-2">
                <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
                  Search by seller handle
                  <input
                    type="text"
                    name="handle"
                    defaultValue={handle}
                    placeholder="some_user"
                    className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]"
                  />
                </label>
                <div className="flex items-end">
                  <Button type="submit"><Search className="size-4 shrink-0" aria-hidden />Search</Button>
                </div>
              </form>
              {shownQueue.length === 0 ? (
                <p className="mt-3 text-sm text-[#b3a694]">
                  {handle ? `No unclaimed finds for “${handle}”.` : "Nothing waiting to be claimed right now."}
                </p>
              ) : (
                <ul className="mt-3 flex flex-col gap-3">
                  {shownQueue.map((find) => (
                    <FindRow key={find.id} find={find} action="claim" />
                  ))}
                </ul>
              )}
            </section>

            {claims.length > 0 ? (
              <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Your claims</h3>
                <ul className="flex flex-col gap-3">
                  {claims.map((find) => (
                    <FindRow key={find.id} find={find} action={find.status === "claimed" && find.listingId ? "view" : "none"} />
                  ))}
                </ul>
              </section>
            ) : null}

            {isAdmin && pendingReview.length > 0 ? (
              <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
                <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Waiting on Dan</h3>
                <p className="text-sm text-[#b3a694]">Claims from sellers Charsi couldn&apos;t verify itself. Approve drafts the post under the seller — never under you.</p>
                <ul className="mt-3 flex flex-col gap-3">
                  {pendingReview.map((find) => (
                    <FindRow key={find.id} find={find} action="review" />
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </main>
    </div>
  );
}

function FindRow({ find, action }: { find: SocialFind; action: "claim" | "review" | "view" | "none" }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-white/10 p-3">
      <p className="text-sm text-[#f3ecdf]">{find.title}</p>
      <p className="text-xs text-[#b3a694]">
        Found on {find.source} · {find.authorHandle ? `by ${find.authorHandle}` : "seller unknown"} · {listingPrice(find.priceCents)}
        {find.status !== "unclaimed" ? ` · ${find.status.replace("_", " ")}` : ""}
      </p>
      <a href={find.sourceUrl} target="_blank" rel="noreferrer" className="text-sm text-[#ecd0ab] underline">
        View the post
      </a>
      <div className="flex flex-wrap gap-2">
        {action === "claim" ? (
          <form action={claimSocialFind}>
            <input type="hidden" name="findId" value={find.id} />
            <Button type="submit"><BadgeCheck className="size-4 shrink-0" aria-hidden />Claim this — it&apos;s mine</Button>
          </form>
        ) : null}
        {action === "review" ? (
          <>
            <form action={reviewSocialFind}>
              <input type="hidden" name="findId" value={find.id} />
              <input type="hidden" name="approve" value="1" />
              <Button type="submit"><Check className="size-4 shrink-0" aria-hidden />Approve</Button>
            </form>
            <form action={reviewSocialFind}>
              <input type="hidden" name="findId" value={find.id} />
              <input type="hidden" name="approve" value="0" />
              <Button type="submit" variant="secondary"><X className="size-4 shrink-0" aria-hidden />Deny</Button>
            </form>
          </>
        ) : null}
        {action === "view" && find.listingId ? (
          <Link href={`/listings/${find.listingId}`} className={CTA_LINK_CLASS}>
            View the draft
          </Link>
        ) : null}
      </div>
    </li>
  );
}

async function claimSocialFind(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/claims?notice=error");
  const findId = String(formData.get("findId") ?? "");
  if (!findId) redirect("/claims?notice=error");
  try {
    const result = await claimFind(user.id, { id: user.id, name: user.name, avatar: user.avatar }, findId);
    if ("error" in result) redirect("/claims?notice=error");
    redirect(`/claims?notice=${result.pendingReview ? "review" : "claimed"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/claims?notice=error");
    throw error;
  }
}

async function reviewSocialFind(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/claims?notice=error");
  const findId = String(formData.get("findId") ?? "");
  const approve = formData.get("approve") === "1";
  if (!findId) redirect("/claims?notice=error");
  try {
    const result = await reviewClaim(user.id, findId, approve);
    if ("error" in result) redirect("/claims?notice=error");
    redirect(`/claims?notice=${approve ? "approved" : "denied"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/claims?notice=error");
    throw error;
  }
}

async function submitSocialFind(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user) redirect("/claims?notice=error");
  const url = String(formData.get("url") ?? "").trim();
  const authorHandle = String(formData.get("authorHandle") ?? "").trim();
  const parsed = parseSocialUrl(url);
  if (!parsed) redirect("/claims?notice=invalid");
  try {
    const { isNew } = await storeSocialFind({
      source: parsed.provider,
      sourcePostId: parsed.postId,
      sourceUrl: url,
      authorHandle,
      title: `Found on ${parsed.provider}`,
    });
    redirect(`/claims?notice=${isNew ? "submitted" : "already-there"}`);
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) redirect("/claims?notice=error");
    throw error;
  }
}
