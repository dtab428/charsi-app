import { CHARSI_GOLD, sendDiscordDM, type DiscordComponent, type DiscordEmbed, type DiscordSendResult } from "./discord";
import { ticketCategoryLabel, ticketFunnelPrompts } from "./ticket-categories";
import type { Ticket } from "./tickets";

/**
 * The Discord path for a pre-filled ticket (migration 036): after
 * the web form creates the ticket, the bot DMs the reporter the
 * ticket already formatted — the order facts, the category, and the
 * exact questions the funnel needs next — with a button straight to
 * the ticket on Charsi. The DM is a handoff, not a conversation:
 * the bot does not read DM replies in this slice (the gateway/DM
 * work is a separate build), so the embed says plainly to answer on
 * the ticket page.
 *
 * sendTicketDM never throws: a failed DM returns { ok: false } and
 * the web form tells the user the ticket is open on the site either
 * way. The bot can only DM users it shares a server with — a 403
 * here is the normal signal for that.
 */

/** Pure: the DM embed for a ticket — order facts first, then what the funnel needs next. */
export function buildTicketDMEmbed(ticket: Ticket, origin: string): DiscordEmbed {
  const lines: string[] = [];
  if (ticket.category) lines.push(`**${ticketCategoryLabel(ticket.category)}**`);
  if (ticket.orderSnapshot) {
    const snapshot = ticket.orderSnapshot;
    lines.push(
      `${snapshot.cardName}${snapshot.printLabel ? ` · ${snapshot.printLabel}` : ""}${snapshot.condition ? ` · ${snapshot.condition}` : ""} — $${(snapshot.priceCents / 100).toFixed(2)}`,
      `Ordered ${snapshot.orderDate} · ${snapshot.deliveryStatus}`,
    );
    if (snapshot.trackingNumber) {
      lines.push(`Tracking: ${snapshot.carrier ?? "carrier not recorded"} ${snapshot.trackingNumber} · ${snapshot.trackingStatus}`);
    }
  }
  lines.push("", ticket.message.length > 500 ? `${ticket.message.slice(0, 499)}…` : ticket.message);
  if (ticket.category) {
    lines.push("", "To move this along, support will need:");
    for (const prompt of ticketFunnelPrompts(ticket.category)) lines.push(`• ${prompt}`);
    if (ticket.category === "not_as_described" || ticket.category === "damaged") {
      lines.push("You can add those photos from the ticket page.");
    }
  }
  lines.push("", "Reply on the ticket page — I don't read DMs yet, so answers here won't reach support.");
  return {
    title: `Ticket opened — ${ticket.subject || "support ticket"}`,
    description: lines.join("\n").slice(0, 4000),
    url: `${origin}/support/tickets?id=${ticket.id}`,
    color: CHARSI_GOLD,
    footer: { text: "Charsi support — a person (Dan) works through tickets, never an auto-reply." },
  };
}

/** The "View ticket" link button under the DM embed. */
export function buildTicketDMComponents(ticket: Ticket, origin: string): DiscordComponent[] {
  return [
    {
      type: 1,
      components: [{ type: 2, style: 5, label: "View ticket on Charsi", url: `${origin}/support/tickets?id=${ticket.id}` }],
    },
  ];
}

export async function sendTicketDM(userId: string, ticket: Ticket, origin: string): Promise<DiscordSendResult> {
  return sendDiscordDM(userId, [buildTicketDMEmbed(ticket, origin)], buildTicketDMComponents(ticket, origin));
}
