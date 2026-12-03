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
  priceCents: number;
  url: string;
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
      `- ${listing.cardName}${listing.printLabel ? ` · ${listing.printLabel}` : ""} — ${dollars(listing.priceCents)} — ${listing.url}`,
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
        `<li><a href="${escapeHtml(listing.url)}">${escapeHtml(listing.cardName)}</a>${listing.printLabel ? ` · ${escapeHtml(listing.printLabel)}` : ""} — ${escapeHtml(dollars(listing.priceCents))}</li>`,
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
    `The seller is ${input.sellerName} — they'll be in touch about payment. Charsi auctions don't take payment in the app yet, so arrange payment with the seller directly, then they mark the listing sold.`,
    "",
    `View the listing: ${input.url}`,
  ].join("\n");
  const html = [
    `<p>${escapeHtml(auctionGreeting(input.winnerName))}</p>`,
    `<p>You won the auction for <a href="${escapeHtml(input.url)}">${escapeHtml(card)}</a> at ${escapeHtml(dollars(input.amountCents))}.</p>`,
    `<p>The seller is ${escapeHtml(input.sellerName)} — they'll be in touch about payment. Charsi auctions don't take payment in the app yet, so arrange payment with the seller directly, then they mark the listing sold.</p>`,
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
