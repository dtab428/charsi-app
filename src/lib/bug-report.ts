import { CHARSI_GOLD, sendDiscordDM, type DiscordComponent, type DiscordEmbed, type DiscordSendResult } from "./discord";
import { adminDiscordUserId } from "./delivery-watch";
import { emitNotification, type EmitInput, type EmitResult } from "./notifications";
import type { Ticket } from "./tickets";

/**
 * Bug reports (Dec 25, 2026, Dan on a voice call): users need a way
 * to report a bug — through the Discord bot, a DM, or the site —
 * "a little flow for reporting something" that reaches Dan.
 *
 * A bug report IS a ticket with category "bug" — same store as
 * every other ticket (tickets.ts, migration 036), no second store.
 * It carries what happened + where (page / server / channel) and an
 * optional screenshot as a Blob URL, never image bytes in the DB.
 * Every bug report pings Dan twice over: a short human DM with a
 * link to the ticket, and a row in his in-app feed (slice 22) so it
 * shows in the admin panel's tickets list too. Email is deliberately
 * NOT built here — the site form + Discord cover it.
 *
 * notifyDanOfBugReport never throws: no admin configured, a failed
 * DM, or a missing notifications table all come back as data, and
 * the caller tells the reporter the ticket is filed either way.
 */

/** Max "where did it happen" text — a page, server, or channel name, not an essay. */
export const MAX_BUG_WHERE_CHARS = 200;

/** Pure: the "where" of a bug report — a trimmed page/server/channel, null when blank or missing. */
export function parseBugWhere(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_BUG_WHERE_CHARS);
}

/** Pure: the subject line for a bug ticket — the where, when given, so the queue reads at a glance. */
export function bugTicketSubject(where: string | null): string {
  return where ? `Bug report — ${where}` : "Bug report";
}

/** Pure: the ticket message — what happened, then where, so Dan never has to ask. */
export function buildBugTicketMessage(description: string, where: string | null): string {
  return where ? `${description}\n\nWhere: ${where}` : description;
}

/** Pure: the DM embed Dan gets for a bug report — short, human, reporter first, ticket link on the embed. */
export function buildBugReportDMEmbed(ticket: Ticket, origin: string): DiscordEmbed {
  const body = ticket.message.length > 1500 ? `${ticket.message.slice(0, 1499)}…` : ticket.message;
  return {
    title: "Bug report on Charsi",
    description: `hey — ${ticket.reporterName} found something broken:\n\n${body}`,
    url: `${origin}/support/tickets?id=${ticket.id}`,
    color: CHARSI_GOLD,
    footer: { text: "Filed from the site or the bot — it's in the ticket queue too." },
  };
}

/** The "View ticket" link button under Dan's bug-report DM. */
export function buildBugReportDMComponents(ticket: Ticket, origin: string): DiscordComponent[] {
  return [
    {
      type: 1,
      components: [{ type: 2, style: 5, label: "View ticket on Charsi", url: `${origin}/support/tickets?id=${ticket.id}` }],
    },
  ];
}

export type NotifyDanOfBugReportDeps = {
  sendDm?: (userId: string, embeds: DiscordEmbed[], components?: DiscordComponent[]) => Promise<DiscordSendResult>;
  emit?: (input: EmitInput, origin?: string) => Promise<EmitResult>;
};

export type NotifyDanOfBugReportResult = {
  /** False when ADMIN_DISCORD_USER_ID is unset — nothing was sent anywhere. */
  adminConfigured: boolean;
  /** The human DM to Dan, or null when no admin is configured. */
  dm: DiscordSendResult | null;
  /** True when the feed row was created (the bell + admin-panel signal). */
  feedCreated: boolean;
};

/**
 * Ping Dan about a bug report: a human DM with a link to the ticket,
 * plus a row in his in-app feed. The feed emit skips its own Discord
 * fan-out — the DM below is the one Dan gets, so he is never pinged
 * twice for the same report. Best-effort throughout; a failed DM or
 * a missing table never throws.
 */
export async function notifyDanOfBugReport(
  ticket: Ticket,
  origin: string,
  deps: NotifyDanOfBugReportDeps = {},
): Promise<NotifyDanOfBugReportResult> {
  const adminId = adminDiscordUserId();
  if (!adminId) return { adminConfigured: false, dm: null, feedCreated: false };
  const emit = deps.emit ?? emitNotification;
  const sendDm = deps.sendDm ?? sendDiscordDM;
  const preview = ticket.message.length > 200 ? `${ticket.message.slice(0, 199)}…` : ticket.message;
  const emitted = await emit(
    {
      userId: adminId,
      type: "ticket_created",
      title: `Bug report from ${ticket.reporterName}`,
      body: preview,
      link: `/support/tickets?id=${ticket.id}`,
      refType: "ticket",
      refId: ticket.id,
      skipChannels: ["discord"],
    },
    origin,
  ).catch(
    (): EmitResult => ({ created: false, delivered: { discordDm: false, email: false } }),
  );
  const dm = await sendDm(adminId, [buildBugReportDMEmbed(ticket, origin)], buildBugReportDMComponents(ticket, origin)).catch(
    (): DiscordSendResult => ({ configured: false, ok: false }),
  );
  return { adminConfigured: true, dm, feedCreated: emitted.created };
}
