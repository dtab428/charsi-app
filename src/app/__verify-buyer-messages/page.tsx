import type { Metadata } from "next";
import Link from "next/link";
import { BuyerMessageBody } from "@/components/listing-detail";
import type { InquiryRow } from "@/lib/marketplace";

export const metadata: Metadata = { title: "Verify buyer messages · Charsi" };

/**
 * TEMPORARY verification harness (Dec 26, 2026 — buyer-messages-entry
 * slice): renders the listing page's "Messages from buyers" section
 * VERBATIM — same container, header, empty state and row markup as
 * ListingDetail — with canned inquiries, so the seller view can be
 * checked at desktop + 390px without a live listing that has buyer
 * messages. DELETE THIS FILE (and the temporary export on
 * BuyerMessageBody) before merging; it ships nothing.
 */
const WITH_MESSAGES: InquiryRow[] = [
  {
    id: "inq-1",
    listingId: "listing-1",
    buyerId: "buyer-dan",
    buyerName: "dan",
    message: "Ok",
    createdAt: new Date(Date.now() - 1000 * 60 * 6).toISOString(),
    conversationId: "11111111-2222-3333-4444-555555555555",
  },
  {
    id: "inq-2",
    listingId: "listing-1",
    buyerId: "buyer-avery",
    buyerName: "AveryLongBuyerNameThatMightOverflow",
    message:
      "Hi! Is this still available? I have been looking for this exact print for months and I would love to know whether you would consider a slightly lower price given the small scratch on the back corner that I can see in the third photo.",
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 5).toISOString(),
    conversationId: "22222222-3333-4444-5555-666666666666",
  },
  {
    id: "inq-3",
    listingId: "listing-1",
    buyerId: "buyer-sam",
    buyerName: "sam",
    message: "Would you take $40?",
    createdAt: new Date(Date.now() - 1000 * 60 * 60 * 26).toISOString(),
    conversationId: null,
  },
];

function MessagesSection({ inquiries }: { inquiries: InquiryRow[] | null }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Messages from buyers</h3>
        <Link href="/messages" className="shrink-0 text-xs text-[#ecd0ab] hover:underline">
          View all in Messages
        </Link>
      </div>
      {inquiries === null ? (
        <p className="text-sm text-[#b3a694]">Loading…</p>
      ) : inquiries.length === 0 ? (
        <p className="text-sm text-[#b3a694]">No messages yet. Buyers reach you on Discord — your name is on the listing.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {inquiries.map((inquiry) => (
            <li key={inquiry.id}>
              {inquiry.conversationId ? (
                <Link
                  href={`/messages/${inquiry.conversationId}`}
                  aria-label={`Open conversation with ${inquiry.buyerName}`}
                  className="group flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3 hover:border-[#d4a574]/60"
                >
                  <BuyerMessageBody inquiry={inquiry} showOpenAction />
                </Link>
              ) : (
                <div className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3">
                  <BuyerMessageBody inquiry={inquiry} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function VerifyBuyerMessagesPage() {
  return (
    <div className="min-h-screen bg-[#14110e]">
      <main className="mx-auto flex w-full max-w-[900px] flex-col gap-6 px-4 py-6">
        <h1 className="text-xl font-medium text-[#f3ecdf]">Harness: with messages</h1>
        <MessagesSection inquiries={WITH_MESSAGES} />
        <h1 className="text-xl font-medium text-[#f3ecdf]">Harness: empty state</h1>
        <MessagesSection inquiries={[]} />
        <h1 className="text-xl font-medium text-[#f3ecdf]">Harness: loading state</h1>
        <MessagesSection inquiries={null} />
      </main>
    </div>
  );
}
