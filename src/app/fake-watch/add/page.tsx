import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SiteHeader } from "@/components/account-menu";
import { Button } from "@/components/ui/button";
import { Flag } from "lucide-react";
import {
  FAKE_SIGNALS,
  FAKE_WATCH_NAME,
  FAKE_WATCH_PATH,
  fakeSignalLabel,
  isFakeWatchAdmin,
  validateFakeWatchInput,
} from "@/lib/fake-watch";
import { createFakeWatchEntry } from "@/lib/fake-watch-store";
import { currentUser } from "@/lib/session";

export const metadata: Metadata = { title: `Add a fake listing · ${FAKE_WATCH_NAME} · Charsi` };

/** Add one entry — Dan only. The form posts here as a server
 *  action; the API route is the same add path for chat intake. */
async function addFakeListing(formData: FormData) {
  "use server";
  const user = await currentUser();
  if (!user || !isFakeWatchAdmin(user.id)) redirect(`${FAKE_WATCH_PATH}?notice=error`);
  const signals = FAKE_SIGNALS.map((signal) => signal.id).filter((id) => formData.get(`signal-${id}`) === "on");
  const priceRaw = String(formData.get("price") ?? "").replace(/[$,\s]/g, "");
  const priceCents = priceRaw ? Math.round(parseFloat(priceRaw) * 100) : null;
  const validated = validateFakeWatchInput({
    ebayItemId: String(formData.get("ebayItemId") ?? "").trim() || null,
    cardName: String(formData.get("cardName") ?? ""),
    setName: String(formData.get("setName") ?? ""),
    claimedGrade: String(formData.get("claimedGrade") ?? ""),
    sellerName: String(formData.get("sellerName") ?? ""),
    priceCents: priceCents !== null && Number.isFinite(priceCents) && priceCents > 0 ? priceCents : null,
    spottedAt: String(formData.get("spottedAt") ?? "") || undefined,
    notes: String(formData.get("notes") ?? ""),
    signals,
  });
  if (!validated.ok) redirect("/fake-watch/add?notice=error");
  await createFakeWatchEntry(validated.entry);
  redirect(`${FAKE_WATCH_PATH}?notice=added`);
}

export default async function FakeWatchAddPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string }>;
}) {
  const user = await currentUser();
  const params = await searchParams;
  if (!user || !isFakeWatchAdmin(user.id)) {
    return (
      <div className="min-h-screen">
        <SiteHeader />
        <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Add a fake listing</h1>
          <p className="text-sm text-[#b3a694]">
            Only Dan can add Fake Watch entries. Sign in with Discord as Dan to add one.
          </p>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">Add a fake listing</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Flag a fake eBay listing. The eBay item id is the 9–13 digit number in the listing URL — the
            permalink is built from it automatically.
          </p>
          {params.notice === "error" ? (
            <p className="mt-2 text-sm text-[#ecd0ab]">That didn&apos;t save — check the card name and item id.</p>
          ) : null}
        </div>
        <form action={addFakeListing} className="flex max-w-[640px] flex-col gap-4">
          <label className="flex flex-col gap-1 text-sm">
            Card name
            <input name="cardName" required maxLength={160} className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2" />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Set
            <input name="setName" maxLength={120} className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2" />
          </label>
          <div className="flex gap-4">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              Claimed grade
              <input name="claimedGrade" maxLength={40} placeholder="PSA 9" className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2" />
            </label>
            <label className="flex flex-1 flex-col gap-1 text-sm">
              eBay item id
              <input
                name="ebayItemId"
                required
                inputMode="numeric"
                pattern="[0-9]{9,13}"
                placeholder="123456789012"
                className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2"
              />
            </label>
          </div>
          <div className="flex gap-4">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              Seller
              <input name="sellerName" maxLength={120} className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2" />
            </label>
            <label className="flex flex-1 flex-col gap-1 text-sm">
              Price it sold at ($)
              <input name="price" inputMode="decimal" placeholder="1500.00" className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2" />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            Date spotted
            <input name="spottedAt" type="date" className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2" />
          </label>
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm">Why it is fake — check everything that applies</legend>
            {FAKE_SIGNALS.map((signal) => (
              <label key={signal.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name={`signal-${signal.id}`} />
                {fakeSignalLabel(signal.id)}
              </label>
            ))}
          </fieldset>
          <label className="flex flex-col gap-1 text-sm">
            Notes — anything else that gives it away
            <textarea name="notes" rows={4} maxLength={4000} className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2" />
          </label>
          <div>
            <Button type="submit"><Flag className="size-4 shrink-0" aria-hidden />Flag it as fake</Button>
          </div>
        </form>
      </main>
    </div>
  );
}
