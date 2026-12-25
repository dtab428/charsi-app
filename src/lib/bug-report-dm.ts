import { CHARSI_GOLD, sendDiscordDM, type DiscordComponent, type DiscordEmbed, type DiscordSendResult } from "./discord";
import { buildBugReportDMComponents, buildBugTicketMessage, bugTicketSubject, notifyDanOfBugReport, parseBugWhere, type NotifyDanOfBugReportResult } from "./bug-report";
import { defaultTicketStore, parseTicketMessage, type Ticket } from "./tickets";

/**
 * The DM side of the bug-report flow (Dec 25, 2026): a user DMs the
 * bot "I found a bug..." and the bot walks them through it in plain
 * human words — what happened, where, then a yes/no confirm — and
 * files the ticket. No slash command needed.
 *
 * This is deliberately a SMALL intake function, not a bot rebuild:
 * the general-AI bot owns the conversational voice overall, and when
 * its brain is live it can call this same function for a user who
 * wants to report a bug instead of running this keyword flow. The
 * gateway routes DMs here today (worker/discord-gateway.ts needs the
 * DIRECT_MESSAGES intent for that — see its INTENTS comment).
 *
 * State is per-user and in-memory (the gateway is one long-running
 * process; a restart drops an in-flight report and the user just
 * starts over — the bot says so if it has to). It expires after
 * 30 minutes of silence. Tests inject their own store.
 */

export type BugReportDmStep = "awaiting_description" | "awaiting_where" | "awaiting_confirm";

export type BugReportDmState = {
  step: BugReportDmStep;
  description: string | null;
  where: string | null;
  updatedAt: number;
};

export type BugReportDmStore = {
  get: (userId: string) => BugReportDmState | null;
  set: (userId: string, state: BugReportDmState) => void;
  clear: (userId: string) => void;
};

export function memoryBugReportDmStore(): BugReportDmStore {
  const map = new Map<string, BugReportDmState>();
  return {
    get: (userId) => map.get(userId) ?? null,
    set: (userId, state) => {
      map.set(userId, state);
    },
    clear: (userId) => {
      map.delete(userId);
    },
  };
}

/** The gateway process's own store — one per process, so a DM conversation survives across dispatches. */
export const defaultBugReportDmStore = memoryBugReportDmStore();

/** A report left half-finished goes stale after this long; the next DM starts over. */
export const BUG_REPORT_DM_STALE_MS = 30 * 60 * 1000;

const BUG_WORDS = [
  "bug",
  "broken",
  "glitch",
  "crash",
  "error",
  "not working",
  "doesn't work",
  "doesnt work",
  "isn't working",
  "isnt working",
  "report",
  "issue",
  "problem",
  "wrong",
  "broke",
];

/** Pure: does this DM sound like a bug report at all? */
export function looksLikeBugReport(text: string): boolean {
  const lower = text.toLowerCase();
  return BUG_WORDS.some((word) => lower.includes(word));
}

/** Pure: is this message JUST the trigger — "I found a bug" with nothing after it? */
export function isBareBugTrigger(text: string): boolean {
  return /^(hey|hi|hello|yo|please|pls)?[,.!\s]*(i found|found|there'?s|there is|i think i found|reporting|report|this is|i want to report|i need to report)?[,.!\s]*(a |an |the )?(bug|issue|problem|glitch)[.!?\s]*$/i.test(text.trim());
}

/** Pure: pull the description out of a first message — drop a leading "I found a bug" and keep the rest. */
export function stripBugTrigger(text: string): string {
  const stripped = text
    .trim()
    .replace(/^(hey|hi|hello|yo|please|pls)?[,.!\s]*(i found|found|there'?s|there is|i think i found|reporting|report|this is|i want to report|i need to report)?[,.!\s]*(a |an |the )?(bug|issue|problem|glitch)[:\s—–-]*/i, "")
    .trim();
  return stripped || text.trim();
}

function isYes(text: string): boolean {
  return /^(yes|yeah|yep|y|file it|send it|go ahead|ok|okay|sure|do it|please)$/i.test(text.trim());
}

function isNo(text: string): boolean {
  return /^(no|nope|n|nah|don'?t|never ?mind|cancel|drop it)$/i.test(text.trim());
}

function isCancel(text: string): boolean {
  return /^(cancel|never ?mind|stop|forget it|drop it)$/i.test(text.trim());
}

function isSkip(text: string): boolean {
  return /^(skip|don'?t know|dont know|idk|no idea|n\/a|none|nope)$/i.test(text.trim());
}

/** Pure: the reply embed for a bug-report DM — plain words, and the ticket link as a button when one exists. */
export function buildBugReportReplyEmbed(text: string): DiscordEmbed {
  return { description: text, color: CHARSI_GOLD };
}

export type BugReportDmDeps = {
  store?: BugReportDmStore;
  createTicket?: (input: {
    reporterId: string;
    reporterName: string;
    subject: string;
    message: string;
    source: "discord";
    category: "bug";
  }) => Promise<Ticket>;
  notifyDan?: (ticket: Ticket, origin: string) => Promise<NotifyDanOfBugReportResult>;
  sendReply?: (userId: string, embeds: DiscordEmbed[], components?: DiscordComponent[]) => Promise<DiscordSendResult>;
  now?: () => number;
};

export type BugReportDmResult = {
  /** False when this DM is not a bug report at all — the gateway ignores it. */
  handled: boolean;
  /** The words the bot sent back, or null when nothing was sent. */
  reply: string | null;
  /** The ticket, once filed. */
  ticket: Ticket | null;
  /** True when Dan's DM about the report went through. */
  dmNotified: boolean;
};

/**
 * One DM turn of the bug-report flow. Sends its own reply (via the
 * sendReply dep, default sendDiscordDM) and returns what happened.
 * Never throws for a failed send or a missing table — a failed file
 * still gets an honest reply, and the ticket is never half-created.
 */
export async function handleBugReportDM(
  input: { userId: string; username: string; text: string; origin: string },
  deps: BugReportDmDeps = {},
): Promise<BugReportDmResult> {
  const store = deps.store ?? defaultBugReportDmStore;
  const createTicket =
    deps.createTicket ??
    ((createInput: { reporterId: string; reporterName: string; subject: string; message: string; source: "discord"; category: "bug" }) =>
      defaultTicketStore.create({ ...createInput, listingId: null, orderId: null, orderSnapshot: null, photoUrls: [] }));
  const notifyDan = deps.notifyDan ?? notifyDanOfBugReport;
  const sendReply = deps.sendReply ?? sendDiscordDM;
  const now = deps.now ?? Date.now;
  const none: BugReportDmResult = { handled: false, reply: null, ticket: null, dmNotified: false };

  const text = input.text.trim();
  if (!text) return none;
  let state = store.get(input.userId);
  if (state && now() - state.updatedAt > BUG_REPORT_DM_STALE_MS) {
    store.clear(input.userId);
    state = null;
  }

  const send = async (reply: string, ticket: Ticket | null = null): Promise<BugReportDmResult> => {
    const components = ticket ? buildBugReportDMComponents(ticket, input.origin) : undefined;
    await sendReply(input.userId, [buildBugReportReplyEmbed(reply)], components).catch(() => ({ configured: false, ok: false }) as DiscordSendResult);
    return { handled: true, reply, ticket, dmNotified: false };
  };

  if (state && isCancel(text)) {
    store.clear(input.userId);
    return send("no worries — dropped it, nothing filed.");
  }

  if (!state) {
    if (!looksLikeBugReport(text)) return none;
    if (isBareBugTrigger(text)) {
      store.set(input.userId, { step: "awaiting_description", description: null, where: null, updatedAt: now() });
      return send("hey, sorry something broke — what happened? tell me in a sentence or two and I'll file it for Dan.");
    }
    const description = parseTicketMessage(stripBugTrigger(text));
    if (!description) {
      store.set(input.userId, { step: "awaiting_description", description: null, where: null, updatedAt: now() });
      return send("hey, sorry something broke — what happened? tell me in a sentence or two and I'll file it for Dan.");
    }
    store.set(input.userId, { step: "awaiting_where", description, where: null, updatedAt: now() });
    return send("got it — where did it happen? a page, a server, a channel — or just say skip.");
  }

  if (state.step === "awaiting_description") {
    const description = parseTicketMessage(text);
    if (!description) {
      return send("that's a lot — can you shorten it to under 1,000 characters?");
    }
    store.set(input.userId, { step: "awaiting_where", description, where: state.where, updatedAt: now() });
    return send("got it — where did it happen? a page, a server, a channel — or just say skip.");
  }

  if (state.step === "awaiting_where") {
    const where = isSkip(text) ? null : parseBugWhere(text);
    const description = state.description ?? "";
    store.set(input.userId, { step: "awaiting_confirm", description, where, updatedAt: now() });
    const whereLine = where ? `Where: ${where}` : "Where: not given";
    return send(`here's what I'll file:\n\n"${description}"\n${whereLine}\n\nsay yes to file it, or no to drop it.`);
  }

  // awaiting_confirm.
  if (isNo(text)) {
    store.clear(input.userId);
    return send("got it — dropped, nothing filed.");
  }
  if (!isYes(text)) {
    return send("just say yes to file it, or no to drop it.");
  }
  const description = state.description ?? "";
  const where = state.where;
  let ticket: Ticket | null = null;
  try {
    ticket = await createTicket({
      reporterId: input.userId,
      reporterName: input.username,
      subject: bugTicketSubject(where),
      message: buildBugTicketMessage(description, where),
      source: "discord",
      category: "bug",
    });
  } catch {
    return send("I tried to file that and it didn't save — try again in a bit, or report it from the support page on the site.");
  }
  store.clear(input.userId);
  const notified = await notifyDan(ticket, input.origin).catch(
    (): NotifyDanOfBugReportResult => ({ adminConfigured: false, dm: null, feedCreated: false }),
  );
  const dmNote = notified.dm?.ok ? "Dan's been pinged about it." : "the ping to Dan didn't go through, but it's in the queue on the site either way.";
  const filed = await send(`filed — ${dmNote} Here's the ticket: ${input.origin}/support/tickets?id=${ticket.id}`, ticket);
  return { ...filed, ticket, dmNotified: notified.dm?.ok === true };
}
