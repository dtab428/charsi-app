import crypto from "node:crypto";
import { dbOne, dbQuery, isDbNotSetupError } from "./db";
import { MAX_MESSAGE } from "./marketplace";
import { isTicketCategory, parseOrderSnapshot, type OrderSnapshot, type TicketCategory } from "./ticket-categories";

/**
 * Support tickets (slice 10, spec §15.4 + §16.2). The queue, not the
 * auto-replies: a ticket is opened from Discord (/ticket, or the
 * "open a ticket" button on an /ask reply the bot could not answer)
 * or from the web, and Dan works through the queue — list, assign,
 * reply, close — from /support/tickets. Built on the existing
 * inquiries route's idea (a stored question about a listing), but a
 * ticket is its own thing: it can concern an order, a listing, or
 * nothing at all, and it carries its own replies.
 *
 * The bot NEVER closes a ticket, NEVER promises a refund, and NEVER
 * drafts a reply in this slice — there is no auto-reply path here at
 * all, only manual replies written by Dan (or the reporter following
 * up on their own ticket). Auto-drafted replies are a later slice.
 *
 * Access: a ticket is visible to its reporter, to the seller of a
 * linked listing, to the parties of a linked order, and to support
 * admins (migration 017's support_admins table — Dan seeds his own
 * Discord id there). Only an admin lists the whole queue, assigns,
 * or closes. The store is behind an interface so tests inject an
 * in-memory fake; the default store is the DB.
 *
 * Slice 22 seam (spec §25): every ticket transition — create,
 * assign, reply, close — goes through exactly one store method
 * here, and every caller (Discord /ticket, the /ask ticket button,
 * POST /api/tickets, the support page) funnels through those four.
 * Slice 22's notification wiring lives in the callers, not the
 * store: a reply from someone other than the reporter emits a
 * ticket_reply notification (POST /api/tickets/[id] and the page's
 * reply action both do it; migration 035 owns the table).
 */

export type TicketStatus = "open" | "assigned" | "closed";
export type TicketSource = "web" | "discord" | "ask";

export type Ticket = {
  id: string;
  reporterId: string;
  reporterName: string;
  subject: string;
  message: string;
  listingId: string | null;
  orderId: string | null;
  source: TicketSource;
  status: TicketStatus;
  assigneeId: string | null;
  assigneeName: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  replyCount: number;
  /** Funnel category (migration 036). Null for pre-036 tickets and tickets not about an order problem. */
  category: TicketCategory | null;
  /** Order facts frozen at ticket time (migration 036). Null when the ticket is not order-linked. */
  orderSnapshot: OrderSnapshot | null;
  /** Evidence photo URLs (ticket_photos, migration 036). Populated by get(); list results leave it empty. */
  photoUrls: string[];
};

export type TicketReply = {
  id: string;
  ticketId: string;
  authorId: string;
  authorName: string;
  message: string;
  createdAt: string;
};

export type TicketStore = {
  create: (input: {
    reporterId: string;
    reporterName: string;
    subject: string;
    message: string;
    listingId?: string | null;
    orderId?: string | null;
    source: TicketSource;
    category?: TicketCategory | null;
    orderSnapshot?: OrderSnapshot | null;
    /** Evidence photo URLs to attach at creation (Vercel Blob URLs). */
    photoUrls?: string[];
  }) => Promise<Ticket>;
  get: (id: string) => Promise<Ticket | null>;
  listForQueue: (status?: TicketStatus | "all") => Promise<Ticket[]>;
  listForUser: (userId: string) => Promise<Ticket[]>;
  listReplies: (ticketId: string) => Promise<TicketReply[]>;
  /** Evidence photos on a ticket, oldest first. Empty when migration 036 is not applied. */
  listPhotos: (ticketId: string) => Promise<string[]>;
  /** Attach evidence photo URLs to an open ticket. Returns false when the ticket is closed or 036 is not applied. */
  addPhotos: (ticketId: string, urls: string[]) => Promise<boolean>;
  /**
   * The open ticket a reporter already has for an order — the one
   * open ticket per order rule (Dec 25): a second ticket for the
   * same order is never created, the reporter adds to this one
   * instead. "Open" means status open or assigned; a closed ticket
   * never blocks a new one. Matches the order_id link AND the
   * order_snapshot's orderId — demo (seed) orders are stored
   * unlinked (order_id is a UUID column, "demo-1001" is not one),
   * so only the snapshot carries their id. Null when there is none.
   */
  findOpenForOrder: (orderId: string, reporterId: string) => Promise<Ticket | null>;
  /**
   * Same rule for a ticket about a card/listing with no order:
   * one open ticket per reporter per listing. Null when there is
   * none. General tickets (no order, no listing) never dedupe.
   */
  findOpenForListing: (listingId: string, reporterId: string) => Promise<Ticket | null>;
  assign: (id: string, assigneeId: string | null, assigneeName: string | null) => Promise<Ticket | null>;
  reply: (ticketId: string, authorId: string, authorName: string, message: string) => Promise<TicketReply | null>;
  close: (id: string) => Promise<Ticket | null>;
  isAdmin: (userId: string) => Promise<boolean>;
};

export const TICKET_STATUSES: TicketStatus[] = ["open", "assigned", "closed"];

export function isTicketStatus(value: unknown): value is TicketStatus {
  return value === "open" || value === "assigned" || value === "closed";
}

/** Pure: a ticket message is 1–1,000 characters, the same bound as an inquiry. Null when it is not. */
export function parseTicketMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_MESSAGE) return null;
  return trimmed;
}

/**
 * Pure: pull a listing id out of a /ticket option — a bare UUID, or
 * a Charsi listing URL. Null when the text names no listing; the
 * ticket is still opened, just unlinked.
 */
export function parseTicketListingRef(value: string | undefined): string | null {
  if (!value) return null;
  const match = value.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match ? match[0].toLowerCase() : null;
}

/**
 * Pure: keep an order link only when it is a real order id — a
 * UUID, the shape of `orders.id`. Demo (seed) orders carry ids like
 * "demo-1001", which Postgres rejects against the UUID column
 * (`invalid input syntax for type uuid`, 22P02) and the whole ticket
 * create then throws — that was the "page couldn't load" when Dan
 * opened a ticket from a demo order. A non-UUID order is stored
 * unlinked; the ticket still carries the order facts in its
 * orderSnapshot, so support sees the card, price, and tracking and
 * the ticket page still links to the order.
 */
export function normalizeTicketOrderId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}

export function ticketStatusLabel(status: TicketStatus): string {
  if (status === "assigned") return "Assigned";
  if (status === "closed") return "Closed";
  return "Open";
}

/** Pure: who may see this ticket — reporter, linked-listing seller, linked-order party, or a support admin. */
export function ticketCanBeSeenBy(
  ticket: Pick<Ticket, "reporterId" | "listingId" | "orderId">,
  viewerId: string,
  context: { isAdmin: boolean; linkedSellerId?: string | null; orderParty?: boolean },
): boolean {
  if (context.isAdmin) return true;
  if (ticket.reporterId === viewerId) return true;
  if (ticket.listingId && context.linkedSellerId === viewerId) return true;
  if (ticket.orderId && context.orderParty) return true;
  return false;
}

/** Pure: who may reply — the reporter following up, or a support admin. Nobody else, and never the bot. */
export function ticketCanReply(ticket: Pick<Ticket, "reporterId" | "status">, viewerId: string, isAdmin: boolean): boolean {
  if (ticket.status === "closed") return false;
  return isAdmin || ticket.reporterId === viewerId;
}

/** Pure: who may close — a support admin only. The reporter cannot close their own ticket, and the bot never closes one. */
export function ticketCanClose(_ticket: Pick<Ticket, "reporterId" | "status">, _viewerId: string, isAdmin: boolean): boolean {
  return isAdmin;
}

/** Pure: who may assign — a support admin only. */
export function ticketCanAssign(_ticket: Pick<Ticket, "reporterId" | "status">, _viewerId: string, isAdmin: boolean): boolean {
  return isAdmin;
}

/** Pure: one line for a ticket in the queue — status, reporter, and the first words of the message. */
export function ticketSummaryLine(ticket: Pick<Ticket, "status" | "reporterName" | "message" | "subject">): string {
  const subject = ticket.subject ? `${ticket.subject} — ` : "";
  const preview = ticket.message.length > 80 ? `${ticket.message.slice(0, 79)}…` : ticket.message;
  return `[${ticketStatusLabel(ticket.status)}] ${subject}${ticket.reporterName}: ${preview}`;
}

type TicketDbRow = {
  id: string;
  reporterId: string;
  reporterName: string;
  subject: string;
  message: string;
  listingId: string | null;
  orderId: string | null;
  source: string;
  status: string;
  assigneeId: string | null;
  assigneeName: string | null;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  reply_count?: string;
  category?: string | null;
  order_snapshot?: unknown;
};

const TICKET_COLS = [
  "id",
  'reporter_id AS "reporterId"',
  'reporter_name AS "reporterName"',
  "subject",
  "message",
  'listing_id AS "listingId"',
  'order_id AS "orderId"',
  "source",
  "status",
  'assignee_id AS "assigneeId"',
  'assignee_name AS "assigneeName"',
  'created_at AS "createdAt"',
  'updated_at AS "updatedAt"',
  'closed_at AS "closedAt"',
].join(", ");

/** The 036 columns, selected only when they exist — a pre-036 database answers without them. */
const TICKET_COLS_036 = `${TICKET_COLS}, category, order_snapshot AS "order_snapshot"`;

function toTicket(row: TicketDbRow): Ticket {
  const iso = (value: Date | string | null): string | null =>
    value == null ? null : value instanceof Date ? value.toISOString() : String(value);
  return {
    id: row.id,
    reporterId: row.reporterId,
    reporterName: row.reporterName,
    subject: row.subject,
    message: row.message,
    listingId: row.listingId,
    orderId: row.orderId,
    source: row.source === "discord" || row.source === "ask" ? row.source : "web",
    status: isTicketStatus(row.status) ? row.status : "open",
    assigneeId: row.assigneeId,
    assigneeName: row.assigneeName,
    createdAt: iso(row.createdAt) ?? "",
    updatedAt: iso(row.updatedAt) ?? "",
    closedAt: iso(row.closedAt),
    replyCount: row.reply_count != null ? Number(row.reply_count) || 0 : 0,
    category: isTicketCategory(row.category) ? row.category : null,
    orderSnapshot: parseOrderSnapshot(row.order_snapshot),
    // Photos ride on get()/listPhotos, not on the row — list results
    // leave this empty (see the Ticket type note).
    photoUrls: [],
  };
}

function toReply(row: { id: string; ticket_id: string; author_id: string; author_name: string; message: string; created_at: Date }): TicketReply {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    authorId: row.author_id,
    authorName: row.author_name,
    message: row.message,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function withReplyCount(select: string): string {
  return `SELECT ${select}, (SELECT COUNT(*) FROM ticket_replies r WHERE r.ticket_id = t.id) AS reply_count FROM tickets t`;
}

/** Evidence photo URLs for a ticket, oldest first. Empty when migration 036 is not applied. */
async function dbListPhotos(ticketId: string): Promise<string[]> {
  try {
    const rows = await dbQuery<{ url: string }>(`SELECT url FROM ticket_photos WHERE ticket_id = $1 ORDER BY created_at ASC`, [ticketId]);
    return rows.map((row) => row.url);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

export const defaultTicketStore: TicketStore = {
  async create(input) {
    // One open ticket per order (or per listing, when there is no
    // order) — the backstop for the rule, so even a caller that
    // forgets to check first can never create a duplicate. The
    // callers still check first themselves, because the user-facing
    // answer ("you already have an open ticket — here it is") lives
    // there, not here. A closed ticket never blocks a new one.
    if (input.orderId) {
      const existing = await defaultTicketStore.findOpenForOrder(input.orderId, input.reporterId);
      if (existing) return existing;
    } else if (input.listingId) {
      const existing = await defaultTicketStore.findOpenForListing(input.listingId, input.reporterId);
      if (existing) return existing;
    }
    const category = isTicketCategory(input.category) ? input.category : null;
    const snapshot = input.orderSnapshot ?? null;
    const orderId = normalizeTicketOrderId(input.orderId);
    const photoUrls = (input.photoUrls ?? []).filter((url) => typeof url === "string" && url.startsWith("https://")).slice(0, 4);
    let row: TicketDbRow | null;
    try {
      row = await dbOne<TicketDbRow>(
        `INSERT INTO tickets (reporter_id, reporter_name, subject, message, listing_id, order_id, source, category, order_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${TICKET_COLS_036}`,
        [input.reporterId, input.reporterName, input.subject, input.message, input.listingId ?? null, orderId, input.source, category, snapshot ? JSON.stringify(snapshot) : null],
      );
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
      // Pre-036 database: the ticket still opens, just without its
      // category and order snapshot — same fallback as migration 033.
      row = await dbOne<TicketDbRow>(
        `INSERT INTO tickets (reporter_id, reporter_name, subject, message, listing_id, order_id, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${TICKET_COLS}`,
        [input.reporterId, input.reporterName, input.subject, input.message, input.listingId ?? null, orderId, input.source],
      );
    }
    if (!row) throw new Error("Ticket was not created.");
    const ticket = { ...toTicket(row), replyCount: 0 };
    if (photoUrls.length > 0) {
      // Best-effort: a pre-036 database has no ticket_photos table,
      // so the photos are dropped and the ticket still opens.
      try {
        for (const url of photoUrls) {
          await dbQuery(`INSERT INTO ticket_photos (ticket_id, url) VALUES ($1, $2)`, [ticket.id, url]);
        }
        ticket.photoUrls = photoUrls;
      } catch (error) {
        if (!isDbNotSetupError(error)) throw error;
      }
    }
    return ticket;
  },

  async get(id) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    try {
      const row = await dbOne<TicketDbRow>(`${withReplyCount(TICKET_COLS_036)} WHERE t.id = $1`, [id]);
      if (!row) return null;
      const ticket = toTicket(row);
      ticket.photoUrls = await dbListPhotos(id);
      return ticket;
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
      // Pre-036 database: read without the new columns.
      try {
        const row = await dbOne<TicketDbRow>(`${withReplyCount(TICKET_COLS)} WHERE t.id = $1`, [id]);
        return row ? toTicket(row) : null;
      } catch (fallbackError) {
        if (isDbNotSetupError(fallbackError)) return null;
        throw fallbackError;
      }
    }
  },

  async listForQueue(status = "all") {
    try {
      const where = status === "all" ? "" : " WHERE t.status = $1";
      const params = status === "all" ? [] : [status];
      const rows = await dbQuery<TicketDbRow>(`${withReplyCount(TICKET_COLS_036)}${where} ORDER BY t.created_at DESC LIMIT 100`, params);
      return rows.map(toTicket);
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
      // Pre-036 database: list without the new columns.
      const where = status === "all" ? "" : " WHERE t.status = $1";
      const params = status === "all" ? [] : [status];
      const rows = await dbQuery<TicketDbRow>(`${withReplyCount(TICKET_COLS)}${where} ORDER BY t.created_at DESC LIMIT 100`, params);
      return rows.map(toTicket);
    }
  },

  async listForUser(userId) {
    try {
      const rows = await dbQuery<TicketDbRow>(`${withReplyCount(TICKET_COLS_036)} WHERE t.reporter_id = $1 ORDER BY t.created_at DESC LIMIT 50`, [userId]);
      return rows.map(toTicket);
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
      // Pre-036 database: list without the new columns.
      const rows = await dbQuery<TicketDbRow>(`${withReplyCount(TICKET_COLS)} WHERE t.reporter_id = $1 ORDER BY t.created_at DESC LIMIT 50`, [userId]);
      return rows.map(toTicket);
    }
  },

  async listReplies(ticketId) {
    try {
      const rows = await dbQuery<{ id: string; ticket_id: string; author_id: string; author_name: string; message: string; created_at: Date }>(
        `SELECT id, ticket_id, author_id, author_name, message, created_at FROM ticket_replies WHERE ticket_id = $1 ORDER BY created_at ASC`,
        [ticketId],
      );
      return rows.map(toReply);
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },

  async listPhotos(ticketId) {
    return dbListPhotos(ticketId);
  },

  async findOpenForOrder(orderId, reporterId) {
    // A demo id must never reach the order_id comparison — the
    // column is UUID and "demo-1001" throws 22P02 (the PR #78 bug
    // class). Real UUIDs match on the link OR the snapshot; demo
    // ids match on the snapshot only.
    const uuid = normalizeTicketOrderId(orderId);
    const withSnapshot = async () =>
      dbOne<TicketDbRow>(
        uuid
          ? `${withReplyCount(TICKET_COLS_036)} WHERE t.reporter_id = $2 AND t.status IN ('open', 'assigned') AND (t.order_id = $1 OR t.order_snapshot ->> 'orderId' = $1) ORDER BY t.created_at DESC LIMIT 1`
          : `${withReplyCount(TICKET_COLS_036)} WHERE t.reporter_id = $2 AND t.status IN ('open', 'assigned') AND t.order_snapshot ->> 'orderId' = $1 ORDER BY t.created_at DESC LIMIT 1`,
        [orderId, reporterId],
      );
    try {
      const row = await withSnapshot();
      return row ? toTicket(row) : null;
    } catch (error) {
      if (!isDbNotSetupError(error)) throw error;
      // Pre-036 database: no order_snapshot column. A real order
      // still matches on its link; a demo order can never match
      // (its ticket was stored unlinked, with no snapshot).
      if (!uuid) return null;
      const row = await dbOne<TicketDbRow>(
        `${withReplyCount(TICKET_COLS)} WHERE t.reporter_id = $2 AND t.status IN ('open', 'assigned') AND t.order_id = $1 ORDER BY t.created_at DESC LIMIT 1`,
        [orderId, reporterId],
      );
      return row ? toTicket(row) : null;
    }
  },

  async findOpenForListing(listingId, reporterId) {
    const row = await dbOne<TicketDbRow>(
      `${withReplyCount(TICKET_COLS_036)} WHERE t.reporter_id = $2 AND t.status IN ('open', 'assigned') AND t.listing_id = $1 ORDER BY t.created_at DESC LIMIT 1`,
      [listingId, reporterId],
    ).catch(async (error) => {
      if (!isDbNotSetupError(error)) throw error;
      return dbOne<TicketDbRow>(
        `${withReplyCount(TICKET_COLS)} WHERE t.reporter_id = $2 AND t.status IN ('open', 'assigned') AND t.listing_id = $1 ORDER BY t.created_at DESC LIMIT 1`,
        [listingId, reporterId],
      );
    });
    return row ? toTicket(row) : null;
  },

  async addPhotos(ticketId, urls) {
    const clean = urls.filter((url) => typeof url === "string" && url.startsWith("https://")).slice(0, 4);
    if (clean.length === 0) return false;
    try {
      const ticket = await dbOne<{ status: string }>(`SELECT status FROM tickets WHERE id = $1`, [ticketId]);
      if (!ticket || ticket.status === "closed") return false;
      for (const url of clean) {
        await dbQuery(`INSERT INTO ticket_photos (ticket_id, url) VALUES ($1, $2)`, [ticketId, url]);
      }
      return true;
    } catch (error) {
      if (isDbNotSetupError(error)) return false;
      throw error;
    }
  },

  async assign(id, assigneeId, assigneeName) {
    const row = await dbOne<TicketDbRow>(
      `UPDATE tickets
          SET assignee_id = $2, assignee_name = $3, status = CASE WHEN $2 IS NULL THEN 'open' ELSE 'assigned' END, updated_at = now()
        WHERE id = $1 AND status <> 'closed'
        RETURNING ${TICKET_COLS}`,
      [id, assigneeId, assigneeName],
    );
    return row ? toTicket(row) : null;
  },

  async reply(ticketId, authorId, authorName, message) {
    const ticket = await dbOne<{ status: string }>(`SELECT status FROM tickets WHERE id = $1`, [ticketId]);
    if (!ticket || ticket.status === "closed") return null;
    const row = await dbOne<{ id: string; ticket_id: string; author_id: string; author_name: string; message: string; created_at: Date }>(
      `INSERT INTO ticket_replies (ticket_id, author_id, author_name, message) VALUES ($1, $2, $3, $4)
       RETURNING id, ticket_id, author_id, author_name, message, created_at`,
      [ticketId, authorId, authorName, message],
    );
    if (!row) return null;
    await dbQuery(`UPDATE tickets SET updated_at = now() WHERE id = $1`, [ticketId]);
    return toReply(row);
  },

  async close(id) {
    const row = await dbOne<TicketDbRow>(
      `UPDATE tickets SET status = 'closed', closed_at = now(), updated_at = now()
        WHERE id = $1 AND status <> 'closed'
        RETURNING ${TICKET_COLS}`,
      [id],
    );
    return row ? toTicket(row) : null;
  },

  async isAdmin(userId) {
    try {
      const row = await dbOne<{ user_id: string }>(`SELECT user_id FROM support_admins WHERE user_id = $1`, [userId]);
      return row !== null;
    } catch (error) {
      if (isDbNotSetupError(error)) return false;
      throw error;
    }
  },
};

/** In-memory ticket store for tests. `admins` are the support admins for this store. */
export function memoryTicketStore(admins: string[] = []): TicketStore {
  const tickets = new Map<string, Ticket>();
  const replies = new Map<string, TicketReply[]>();
  const adminSet = new Set(admins);
  const now = () => new Date().toISOString();
  const store: TicketStore = {
    async create(input) {
      // Same backstop as the DB store: one open ticket per order
      // (or per listing, when there is no order).
      if (input.orderId) {
        const existing = await store.findOpenForOrder(input.orderId, input.reporterId);
        if (existing) return existing;
      } else if (input.listingId) {
        const existing = await store.findOpenForListing(input.listingId, input.reporterId);
        if (existing) return existing;
      }
      const ticket: Ticket = {
        id: crypto.randomUUID(),
        reporterId: input.reporterId,
        reporterName: input.reporterName,
        subject: input.subject,
        message: input.message,
        listingId: input.listingId ?? null,
        orderId: normalizeTicketOrderId(input.orderId),
        source: input.source,
        status: "open",
        assigneeId: null,
        assigneeName: null,
        createdAt: now(),
        updatedAt: now(),
        closedAt: null,
        replyCount: 0,
        category: isTicketCategory(input.category) ? input.category : null,
        orderSnapshot: input.orderSnapshot ?? null,
        photoUrls: (input.photoUrls ?? []).filter((url) => typeof url === "string" && url.startsWith("https://")).slice(0, 4),
      };
      tickets.set(ticket.id, ticket);
      replies.set(ticket.id, []);
      return ticket;
    },
    async get(id) {
      return tickets.get(id) ?? null;
    },
    async listForQueue(status = "all") {
      const all = [...tickets.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return status === "all" ? all : all.filter((ticket) => ticket.status === status);
    },
    async listForUser(userId) {
      return [...tickets.values()].filter((ticket) => ticket.reporterId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async listReplies(ticketId) {
      return [...(replies.get(ticketId) ?? [])];
    },
    async listPhotos(ticketId) {
      return [...(tickets.get(ticketId)?.photoUrls ?? [])];
    },
    async findOpenForOrder(orderId, reporterId) {
      const open = [...tickets.values()]
        .filter(
          (ticket) =>
            ticket.reporterId === reporterId &&
            ticket.status !== "closed" &&
            (ticket.orderId === orderId || ticket.orderSnapshot?.orderId === orderId),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return open[0] ?? null;
    },
    async findOpenForListing(listingId, reporterId) {
      const open = [...tickets.values()]
        .filter((ticket) => ticket.reporterId === reporterId && ticket.status !== "closed" && ticket.listingId === listingId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return open[0] ?? null;
    },
    async addPhotos(ticketId, urls) {
      const ticket = tickets.get(ticketId);
      if (!ticket || ticket.status === "closed") return false;
      const clean = urls.filter((url) => typeof url === "string" && url.startsWith("https://")).slice(0, 4);
      if (clean.length === 0) return false;
      ticket.photoUrls = [...ticket.photoUrls, ...clean].slice(0, 4);
      ticket.updatedAt = now();
      return true;
    },
    async assign(id, assigneeId, assigneeName) {
      const ticket = tickets.get(id);
      if (!ticket || ticket.status === "closed") return null;
      ticket.assigneeId = assigneeId;
      ticket.assigneeName = assigneeName;
      ticket.status = assigneeId ? "assigned" : "open";
      ticket.updatedAt = now();
      return ticket;
    },
    async reply(ticketId, authorId, authorName, message) {
      const ticket = tickets.get(ticketId);
      if (!ticket || ticket.status === "closed") return null;
      const reply: TicketReply = { id: crypto.randomUUID(), ticketId, authorId, authorName, message, createdAt: now() };
      replies.get(ticketId)?.push(reply);
      ticket.replyCount += 1;
      ticket.updatedAt = now();
      return reply;
    },
    async close(id) {
      const ticket = tickets.get(id);
      if (!ticket || ticket.status === "closed") return null;
      ticket.status = "closed";
      ticket.closedAt = now();
      ticket.updatedAt = now();
      return ticket;
    },
    async isAdmin(userId) {
      return adminSet.has(userId);
    },
  };
  return store;
}
