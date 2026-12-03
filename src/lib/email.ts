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
