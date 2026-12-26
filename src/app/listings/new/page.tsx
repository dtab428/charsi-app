import type { Metadata } from "next";
import { SignInButton, SiteHeader } from "@/components/account-menu";
import { ListCopyForm } from "@/components/list-copy-form";
import { NewListingPicker } from "@/components/sell-anything-form";
import { getCatalog, toPublic } from "@/lib/catalog";
import { listCollection } from "@/lib/collection-store";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: "List a copy · Charsi" };

export default async function NewListingPage({ searchParams }: { searchParams: Promise<{ entry?: string }> }) {
  const { entry: entryId } = await searchParams;
  const user = await currentUser();

  return (
    <div className="min-h-screen">
      <SiteHeader />
      {/* Dec 26 — Dan: the form stretched narrow controls across a
          1200px page and left big dead areas. The page is a single
          form, so it sits in a narrower column (880px) with a smaller
          heading; the form itself packs its short fields two-across
          (see ListCopyForm). No field moved or removed. */}
      <main className="mx-auto flex w-full max-w-[880px] flex-col gap-5 px-4 py-5">
        <div>
          <h1 className="font-serif text-3xl leading-none tracking-tight sm:text-4xl">List a copy</h1>
          <p className="mt-2 text-sm text-[#b3a694]">One exact print, one price. Buyers see the print, the condition, and your name.</p>
        </div>
        {!user ? (
          <div className="flex flex-col items-start gap-3 rounded-2xl border border-dashed border-white/15 p-6">
            <p className="text-[#f3ecdf]">Sign in with Discord to list a copy.</p>
            <SignInButton />
          </div>
        ) : !entryId ? (
          // Slice 14 (§16.3): the listing form gains a product-type
          // picker — a card starts from the collection, anything else
          // starts in the sell-anything form.
          <NewListingPicker />
        ) : (
          <NewListingBody userId={user.id} entryId={entryId} />
        )}
      </main>
    </div>
  );
}

async function NewListingBody({ userId, entryId }: { userId: string; entryId: string }) {
  const entries = await listCollection(userId).catch(() => []);
  const entry = entries.find((candidate) => candidate.id === entryId);
  if (!entry) {
    return (
      <p className="rounded-2xl border border-dashed border-white/15 p-6 text-sm text-[#b3a694]">
        That copy isn’t in your collection any more. Go back to My Collection and pick another one.
      </p>
    );
  }
  const catalog = getCatalog();
  const card = catalog.cards.find((candidate) => candidate.id === entry.cardId);
  if (!card) {
    return <p className="rounded-2xl border border-dashed border-white/15 p-6 text-sm text-[#b3a694]">That card isn’t in the catalog.</p>;
  }
  return <ListCopyForm entry={entry} card={toPublic(catalog, card)} />;
}
