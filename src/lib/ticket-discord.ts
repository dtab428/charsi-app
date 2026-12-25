import { CHARSI_GOLD, sendDiscordDM, type DiscordComponent, type DiscordEmbed, type DiscordSendResult } from "./discord";
import type { Ticket } from "./tickets";

/**
 * The Discord path for a ticket (migration 036, reworked Dec 25
 * after Dan's read of the form): the DM is an update channel, not a
 * copy of the ticket. At creation it is a short confirmation — the
 * card and price, a link to the ticket — and on every later update
 * (a reply, an assignment, a close) the reporter gets another DM
 * with the update and the same link, via the slice-22
 * notification feed. The ticket itself lives on the site; the DM
 * never dumps the message or the funnel's questions into chat.
 *
 * sendTicketDM never throws: a failed DM returns { ok: false } and
 * the web form tells the user the ticket is open on the site either
 * way. The bot can only DM users it shares a server with — a 403
 * here is the normal signal for that.
 */

/** Pure: the DM embed for a ticket — a short confirmation with the ticket link. */
export function buildTicketDMEmbed(ticket: Ticket, origin: string): DiscordEmbed {
  const lines: string[] = [];
  if (ticket.orderSnapshot) {
    const snapshot = ticket.orderSnapshot;
    lines.push(
      `${snapshot.cardName}${snapshot.printLabel ? ` · ${snapshot.printLabel}` : ""}${snapshot.condition ? ` · ${snapshot.condition}` : ""} — $${(snapshot.priceCents / 100).toFixed(2)}`,
    );
  }
  lines.push("Your ticket is open. Dan will reply on the ticket page — I'll DM you here when there's an update.");
  return {
    title: `Ticket opened — ${ticket.subject || "support ticket"}`,
    description: lines.join("\n").slice(0, 4000),
    url: `${origin}/support/tickets?id=${ticket.id}`,
    color: CHARSI_GOLD,
    footer: { text: "Charsi support — replies come from a person (Dan)." },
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
