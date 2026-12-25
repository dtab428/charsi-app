import type { Metadata } from "next";
import { ExternalLink } from "lucide-react";
import { SiteHeader } from "@/components/account-menu";
import { DatabaseSetupNotice } from "@/components/listings";
import { DatabaseUnavailableError } from "@/lib/db";
import {
  FAKE_WATCH_NAME,
  LISTING_STATUS_LABELS,
  ebayPermalink,
  fakeSignalLabel,
  formatPriceCents,
} from "@/lib/fake-watch";
import { listFakeWatchEntries } from "@/lib/fake-watch-store";

export const metadata: Metadata = { title: `${FAKE_WATCH_NAME} · Charsi` };

/**
 * Fake Watch — Dan's public repertoire of fake eBay listings.
 *
 * A mini-blog, newest first: every fake Dan spots gets an entry —
 * the card, the seller, the price it sold at, the date he spotted
 * it, a link back to the eBay listing, and the structured reasons
 * it is fake. The reasons are stored as structured signals (the
 * labeled data the future fake detector learns from), never as
 * guesses: an entry with no signals yet says so honestly.
 *
 * Photos are never stored here — screenshots link out to their
 * Discord CDN URLs. A listing eBay has since deleted stays listed:
 * the flag is the record, not the link.
 */
export default async function FakeWatchPage({
  searchParams,
}: {
  searchParams?: Promise<{ notice?: string }>;
}) {
  let entries: Awaited<ReturnType<typeof listFakeWatchEntries>> = [];
  let unconfigured = false;
  try {
    entries = await listFakeWatchEntries();
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) unconfigured = true;
    else throw error;
  }
  const notice = (await searchParams)?.notice;

  return (
    <div className="min-h-screen">
      <SiteHeader />
      <main className="mx-auto flex w-full max-w-[1200px] flex-col gap-6 px-4 py-6">
        <div>
          <h1 className="font-serif text-4xl leading-none tracking-tight sm:text-5xl">{FAKE_WATCH_NAME}</h1>
          <p className="mt-2 text-sm text-[#b3a694]">
            Fake cards sell on eBay every day — expensive ones, constantly. Dan flags them here so you can see
            what to look for: the card, the seller, what it sold for, and exactly why it is fake.
          </p>
          {notice === "added" ? (
            <p className="mt-2 text-sm text-[#ecd0ab]">Flagged — the fake listing is now on the page.</p>
          ) : null}
        </div>
        {unconfigured ? (
          <DatabaseSetupNotice />
        ) : entries.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-white/15 p-8 text-center text-sm text-[#b3a694]">
            No fake listings flagged yet. Dan adds them as he spots them — on eBay, and from the #fakes channel
            in Discord.
          </p>
        ) : (
          <ul className="flex flex-col gap-4">
            {entries.map((entry) => {
              const price = formatPriceCents(entry.priceCents, entry.priceCurrency);
              const spotted = new Date(entry.spottedAt).toLocaleDateString("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
              });
              return (
                <li key={entry.id} className="rounded-2xl border border-white/10 bg-[#1c1814] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-serif text-xl leading-tight">
                      {entry.cardName}
                      {entry.setName ? <span className="text-[#b3a694]"> · {entry.setName}</span> : null}
                    </span>
                    <span className="rounded-full border border-white/15 px-2.5 py-1 text-xs text-[#b3a694]">
                      Spotted {spotted}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-[#b3a694]">
                    {entry.claimedGrade ? `Claimed ${entry.claimedGrade} · ` : ""}
                    {entry.sellerName ? `Seller ${entry.sellerName} · ` : ""}
                    {price ? `${price} at time of posting` : "Price not recorded"}
                  </p>
                  {entry.listingStatus !== "unknown" && entry.listingStatus !== "active" ? (
                    <p className="mt-2 text-sm text-[#ecd0ab]">{LISTING_STATUS_LABELS[entry.listingStatus]}</p>
                  ) : null}
                  {entry.signals.length > 0 ? (
                    <ul className="mt-3 flex flex-col gap-1">
                      {entry.signals.map((signal) => (
                        <li key={signal} className="text-sm">
                          • {fakeSignalLabel(signal)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 text-sm text-[#b3a694]">
                      Why it is fake: not tagged yet — Dan will add the details.
                    </p>
                  )}
                  {entry.notes ? <p className="mt-3 text-sm whitespace-pre-wrap">{entry.notes}</p> : null}
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    {entry.ebayItemId ? (
                      <a
                        href={ebayPermalink(entry.ebayItemId)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[#ecd0ab] hover:underline"
                      >
                        View on eBay <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                      </a>
                    ) : entry.sourceUrl ? (
                      <a
                        href={entry.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[#ecd0ab] hover:underline"
                      >
                        Original link <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                      </a>
                    ) : null}
                    {entry.imageUrls.map((url, index) => (
                      <a
                        key={`${url}-${index}`}
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[#ecd0ab] hover:underline"
                      >
                        Screenshot {entry.imageUrls.length > 1 ? index + 1 : ""} <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                      </a>
                    ))}
                  </div>
                  <p className="mt-3 text-xs text-[#b3a694]">
                    {entry.source === "discord-fakes-channel"
                      ? "Spotted in the Discord #fakes channel"
                      : "Flagged by Dan"}
                    {entry.ebayItemId ? ` · eBay item ${entry.ebayItemId}` : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </div>
  );
}
