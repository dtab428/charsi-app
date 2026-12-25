/**
 * Alert emails via Resend (free tier, 100/day). Plain fetch — no SDK.
 *
 * The send function never throws for a missing key: when RESEND_API_KEY
 * is unset it returns { configured: false } and callers treat email as
 * unconfigured, the same pattern as the Stripe status route. No key value
 * is ever written anywhere; only the env var names appear here.
 *
 * Note for Dan: Resend's free onboarding@resend.dev sender can only mail
 * the Resend account owner's address until a domain is verified, so alert
 * emails to other addresses need a verified sending domain in Resend.
 */

export type AlertListing = {
  cardName: string;
  printLabel: string;
  /** Null for a priceless (Best Offer) listing — the line reads "price not shown". */
  priceCents: number | null;
  url: string;
  /**
   * Timestamp-photo badge (slice 9, spec §15.3): the listing was
   * published from a Discord draft with an attested timestamp photo.
   * The DM embed marks the line with it; the email builder ignores it.
   */
  timestampPhotoIncluded?: boolean;
  /**
   * Seller badge (slice 12, spec §16.3): the seller holds a live
   * Seller badge (Discord account 30+ days + attestation). The DM
   * embed marks the line with it; the email builder ignores it.
   */
  sellerBadged?: boolean;
};

export type AlertEmail = {
  subject: string;
  text: string;
  html: string;
};

export type SendResult = {
  configured: boolean;
  ok: boolean;
  id?: string;
  error?: string;
};

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

function fromAddress(): string {
  return process.env.RESEND_FROM?.trim() || "onboarding@resend.dev";
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * Pure builder for the "new listings for your favorites" summary email.
 * One email per user, listing every new match. userName may be '' — the
 * greeting falls back to "Hi there".
 */
export function buildAlertEmail(userName: string, newListings: AlertListing[]): AlertEmail {
  const name = userName.trim();
  const greeting = name ? `Hi ${name},` : "Hi there,";
  const count = newListings.length;
  const subject =
    count === 1
      ? `New listing for ${newListings[0]?.cardName ?? "a card on your wishlist"} on Charsi`
      : `${count} new listings for cards on your Charsi wishlist`;
  const lines = newListings.map(
    (listing) =>
      `- ${listing.cardName}${listing.printLabel ? ` · ${listing.printLabel}` : ""} — ${listing.priceCents === null ? "Best Offer" : dollars(listing.priceCents)} — ${listing.url}`,
  );
  const text = [
    greeting,
    "",
    count === 1 ? "A card on your wishlist has a new listing:" : "Cards on your wishlist have new listings:",
    "",
    ...lines,
    "",
    "You're getting this because you turned on listing alerts on Charsi. Turn them off from your account page.",
  ].join("\n");
  const items = newListings
    .map(
      (listing) =>
        `<li><a href="${escapeHtml(listing.url)}">${escapeHtml(listing.cardName)}</a>${listing.printLabel ? ` · ${escapeHtml(listing.printLabel)}` : ""} — ${listing.priceCents === null ? "Best Offer" : escapeHtml(dollars(listing.priceCents))}</li>`,
    )
    .join("");
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${count === 1 ? "A card on your wishlist has a new listing:" : "Cards on your wishlist have new listings:"}</p>`,
    `<ul>${items}</ul>`,
    `<p>You're getting this because you turned on listing alerts on Charsi. Turn them off from your account page.</p>`,
  ].join("");
  return { subject, text, html };
}

/**
 * Auction outcome emails (feature 3). All pure builders, like
 * buildAlertEmail above. Auction emails are transactional — the winner
 * and the seller need to know the outcome whether or not they opted in
 * to the favorites alerts — so the notify helper sends them whenever an
 * email address is on file, and never throws.
 */

export type AuctionEmailInput = {
  cardName: string;
  printLabel: string;
  url: string;
  amountCents: number;
};

function auctionGreeting(name: string): string {
  const trimmed = name.trim();
  return trimmed ? `Hi ${trimmed},` : "Hi there,";
}

function auctionCardLine(cardName: string, printLabel: string): string {
  return printLabel ? `${cardName} · ${printLabel}` : cardName;
}

/** To the winning bidder, when an auction closes with their bid on top. */
export function buildAuctionWonEmail(input: AuctionEmailInput & { winnerName: string; sellerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `You won ${input.cardName} on Charsi`;
  const text = [
    auctionGreeting(input.winnerName),
    "",
    `You won the auction for ${card} at ${dollars(input.amountCents)}.`,
    "",
    `The seller is ${input.sellerName} — you can pay in the app from the listing page (use “Pay now”), or arrange payment with the seller directly. Once they’ve marked it sold, the order shows in your order history.`,
    "",
    `View the listing: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.winnerName))}</p>`,
    `<p>You won the auction for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> at ${escapeHtml(dollars(input.amountCents))}.</p>`,
    `<p>The seller is ${escapeHtml(input.sellerName)} — you can pay in the app from the listing page (use “Pay now”), or arrange payment with the seller directly. Once they’ve marked it sold, the order shows in your order history.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To the seller, when an auction closes with a winning bid. */
export function buildAuctionClosedSellerEmail(input: AuctionEmailInput & { sellerName: string; winnerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `Your auction ended — ${input.winnerName} won ${input.cardName}`;
  const text = [
    auctionGreeting(input.sellerName),
    "",
    `Your auction for ${card} ended, and ${input.winnerName} won it at ${dollars(input.amountCents)}.`,
    "",
    `Once they've paid, mark the listing sold from the listing page. If they don't follow through, use "Winner didn't pay" there instead — that ends the listing and frees the card to list again.`,
    "",
    `View the listing: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.sellerName))}</p>`,
    `<p>Your auction for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> ended, and ${escapeHtml(input.winnerName)} won it at ${escapeHtml(dollars(input.amountCents))}.</p>`,
    `<p>Once they've paid, mark the listing sold from the listing page. If they don't follow through, use “Winner didn't pay” there instead — that ends the listing and frees the card to list again.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To the seller, when an auction closes with no bids at all. */
export function buildAuctionNoBidsEmail(input: Omit<AuctionEmailInput, "amountCents"> & { sellerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `Your auction for ${input.cardName} ended with no bids`;
  const text = [
    auctionGreeting(input.sellerName),
    "",
    `Your auction for ${card} ended with no bids, so the listing is closed.`,
    "",
    `You can list the card again from your collection — a lower starting bid or a longer run sometimes helps.`,
    "",
    `View the listing: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.sellerName))}</p>`,
    `<p>Your auction for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> ended with no bids, so the listing is closed.</p>`,
    `<p>You can list the card again from your collection — a lower starting bid or a longer run sometimes helps.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To a bidder who has just been outbid — the current bid and the new minimum. */
export function buildOutbidEmail(input: AuctionEmailInput & { bidderName: string; minimumCents: number }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `You've been outbid on ${input.cardName}`;
  const text = [
    auctionGreeting(input.bidderName),
    "",
    `Someone outbid you on ${card} — the current bid is now ${dollars(input.amountCents)}, and the minimum bid is ${dollars(input.minimumCents)}.`,
    "",
    `Bid again: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.bidderName))}</p>`,
    `<p>Someone outbid you on <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> — the current bid is now ${escapeHtml(dollars(input.amountCents))}, and the minimum bid is ${escapeHtml(dollars(input.minimumCents))}.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To the seller, 3 and 7 days after an auction reserved for a winner who hasn't paid yet. */
export function buildReservedReminderEmail(input: AuctionEmailInput & { sellerName: string; winnerName: string; daysReserved: number }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `Reminder: ${input.winnerName} is waiting on your ${input.cardName} auction`;
  const text = [
    auctionGreeting(input.sellerName),
    "",
    `It's been ${input.daysReserved} days since ${input.winnerName} won your auction for ${card} at ${dollars(input.amountCents)}, and the sale is still waiting on payment.`,
    "",
    `If they've paid, mark the listing sold from the listing page. If they don't follow through, use "Winner didn't pay" there — that ends the listing and frees the card to list again.`,
    "",
    `View the listing: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.sellerName))}</p>`,
    `<p>It's been ${input.daysReserved} days since ${escapeHtml(input.winnerName)} won your auction for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> at ${escapeHtml(dollars(input.amountCents))}, and the sale is still waiting on payment.</p>`,
    `<p>If they've paid, mark the listing sold from the listing page. If they don't follow through, use “Winner didn't pay” there — that ends the listing and frees the card to list again.</p>`,
  ].join("");
  return { subject, text, html };
}

/**
 * Payment emails (feature 4). All pure builders, like the auction ones
 * above. These are transactional — the buyer and the seller need to know
 * the money moved whether or not they opted in to listing alerts — so
 * the webhook sends them whenever an email address is on file, and never
 * throws.
 */

export type PaymentEmailInput = {
  cardName: string;
  printLabel: string;
  url: string;
  amountCents: number;
};

/** To the buyer, when their payment for a listing goes through. */
export function buildPaymentReceivedBuyerEmail(input: PaymentEmailInput & { buyerName: string; sellerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `Payment received — ${input.cardName} on Charsi`;
  const text = [
    auctionGreeting(input.buyerName),
    "",
    `Your payment of ${dollars(input.amountCents)} for ${card} went through. The seller is ${input.sellerName} — they'll ship it and add tracking to the order.`,
    "",
    `View the order: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.buyerName))}</p>`,
    `<p>Your payment of ${escapeHtml(dollars(input.amountCents))} for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> went through. The seller is ${escapeHtml(input.sellerName)} — they'll ship it and add tracking to the order.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To the seller, when a buyer pays for their listing. */
export function buildPaymentReceivedSellerEmail(input: PaymentEmailInput & { sellerName: string; buyerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `${input.buyerName} paid for your ${input.cardName}`;
  const text = [
    auctionGreeting(input.sellerName),
    "",
    `${input.buyerName} paid ${dollars(input.amountCents)} for ${card}. The money is on its way to your connected payout account on Stripe's normal schedule — ship the card and add the tracking number to the order.`,
    "",
    `Once you've shipped it, mark the order shipped from the order page.`,
    "",
    `View the order: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.sellerName))}</p>`,
    `<p>${escapeHtml(input.buyerName)} paid ${escapeHtml(dollars(input.amountCents))} for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a>. The money is on its way to your connected payout account on Stripe's normal schedule — ship the card and add the tracking number to the order.</p>`,
    `<p>Once you've shipped it, mark the order shipped from the order page.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To the buyer, when a refund is issued for their order. */
export function buildRefundIssuedBuyerEmail(input: PaymentEmailInput & { buyerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `Refund issued — ${input.cardName} on Charsi`;
  const text = [
    auctionGreeting(input.buyerName),
    "",
    `A refund of ${dollars(input.amountCents)} was issued for ${card}. It goes back to the payment method you used — it can take 5–10 business days to show up, depending on your bank.`,
    "",
    `View the order: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.buyerName))}</p>`,
    `<p>A refund of ${escapeHtml(dollars(input.amountCents))} was issued for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a>. It goes back to the payment method you used — it can take 5–10 business days to show up, depending on your bank.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To the seller, when a dispute (chargeback) is opened on their sale — they are the respondent and must submit evidence. */
export function buildDisputeOpenedSellerEmail(input: PaymentEmailInput & { sellerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `A dispute was opened on your ${input.cardName} sale`;
  const text = [
    auctionGreeting(input.sellerName),
    "",
    `The buyer opened a dispute with their bank over ${dollars(input.amountCents)} for ${card}. The dispute is on your Stripe connected account, so you are the respondent — submit your shipping and delivery evidence in your Stripe Express dashboard. Charsi can supply the order record if you need it.`,
    "",
    `View the order: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.sellerName))}</p>`,
    `<p>The buyer opened a dispute with their bank over ${escapeHtml(dollars(input.amountCents))} for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a>. The dispute is on your Stripe connected account, so you are the respondent — submit your shipping and delivery evidence in your Stripe Express dashboard. Charsi can supply the order record if you need it.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To the buyer, when a dispute they filed is opened — what happens next. */
export function buildDisputeOpenedBuyerEmail(input: PaymentEmailInput & { buyerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `Your dispute for ${input.cardName} was opened`;
  const text = [
    auctionGreeting(input.buyerName),
    "",
    `Your bank opened a dispute over ${dollars(input.amountCents)} for ${card}. The order is on hold while the bank reviews it — the seller has been asked to submit their shipping evidence, and Charsi is mediating. You'll hear the outcome here.`,
    "",
    `View the order: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.buyerName))}</p>`,
    `<p>Your bank opened a dispute over ${escapeHtml(dollars(input.amountCents))} for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a>. The order is on hold while the bank reviews it — the seller has been asked to submit their shipping evidence, and Charsi is mediating. You'll hear the outcome here.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To an auction winner who still hasn't paid — a nudge to pay in the app. */
export function buildWinnerPaymentReminderEmail(input: PaymentEmailInput & { winnerName: string }): AlertEmail {
  const card = auctionCardLine(input.cardName, input.printLabel);
  const subject = `Your ${input.cardName} win is waiting on payment`;
  const text = [
    auctionGreeting(input.winnerName),
    "",
    `You won ${card} at ${dollars(input.amountCents)} and the sale is still waiting on payment. Pay in the app from the listing page — use “Pay now” — and the seller will ship it. If you no longer want it, let the seller know so they can release it to the next bidder.`,
    "",
    `Pay now: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.winnerName))}</p>`,
    `<p>You won <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> at ${escapeHtml(dollars(input.amountCents))} and the sale is still waiting on payment. Pay in the app from the listing page — use “Pay now” — and the seller will ship it. If you no longer want it, let the seller know so they can release it to the next bidder.</p>`,
  ].join("");
  return { subject, text, html };
}

/** To a seller, when a payout lands in their bank account. */
export function buildPayoutSentEmail(input: { sellerName: string; amountCents: number; arrivalDate: string | null; url: string }): AlertEmail {
  const subject = `Your Charsi payout of ${dollars(input.amountCents)} is on its way`;
  const text = [
    auctionGreeting(input.sellerName),
    "",
    `Stripe sent a payout of ${dollars(input.amountCents)} to your bank${input.arrivalDate ? ` — expected ${input.arrivalDate}` : ""}. The full history lives in your Stripe Express dashboard.`,
    "",
    `Your account: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.sellerName))}</p>`,
    `<p>Stripe sent a payout of ${escapeHtml(dollars(input.amountCents))} to your bank${input.arrivalDate ? ` — expected ${escapeHtml(input.arrivalDate)}` : ""}. The full history lives in your Stripe Express dashboard.</p>`,
  ].join("");
  return { subject, text, html };
}

/**
 * Send one email through Resend. Returns { configured: false } when no
 * API key is set, and { configured: true, ok: false } when the send
 * fails — it never throws, so one bad send cannot fail a whole cron run.
 */
export async function sendEmail(input: { to: string; subject: string; text: string; html: string }): Promise<SendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return { configured: false, ok: false };
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: fromAddress(), to: input.to, subject: input.subject, text: input.text, html: input.html }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { configured: true, ok: false, error: "Email failed to send." };
    const payload = (await response.json()) as { id?: unknown };
    return { configured: true, ok: true, id: typeof payload.id === "string" ? payload.id : undefined };
  } catch {
    return { configured: true, ok: false, error: "Email failed to send." };
  }
}
