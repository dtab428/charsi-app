import { getCatalog } from "./catalog";
import { dbOne, dbQuery, dbTx, isDbNotSetupError } from "./db";
import { getListingPhotoUrls } from "./marketplace-store";

/**
 * On-site DM threads (Dec 25, 2026): one conversation per
 * (listing, buyer, seller), messages inside it. The seller's reply
 * to a buyer inquiry lives here — the inquiries list on the listing
 * page is a static log, not a conversation.
 *
 * Read state is per participant (buyer_last_read_at /
 * seller_last_read_at), never the global last_seen_at the bell uses —
 * opening one thread must not mark every other thread read. The
 * header badge counts THREADS with unread messages, and the inbox
 * shows the same number, so the two can never disagree.
 *
 * Reads return [] / null when migration 049 is not applied yet
 * (isDbNotSetupError); writes throw so the route answers 503.
 */

export type ConversationRow = {
  id: string;
  listingId: string;
  buyerId: string;
  sellerId: string;
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string | null;
  buyerLastReadAt: string | null;
  sellerLastReadAt: string | null;
};

export type MessageRow = {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  body: string;
  createdAt: string;
};

export type ThreadPreview = ConversationRow & {
  otherId: string;
  otherName: string;
  cardLabel: string;
  thumbnailUrl: string | null;
  lastMessageBody: string | null;
  lastMessageSenderId: string | null;
  lastMessageAt: string | null;
  unread: boolean;
};

const CONVERSATION_COLS = [
  "id",
  'listing_id AS "listingId"',
  'buyer_id AS "buyerId"',
  'seller_id AS "sellerId"',
  `to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
  `to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`,
  `to_char(last_message_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastMessageAt"`,
  `to_char(buyer_last_read_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "buyerLastReadAt"`,
  `to_char(seller_last_read_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "sellerLastReadAt"`,
].join(", ");

const MESSAGE_COLS = [
  "m.id",
  'm.conversation_id AS "conversationId"',
  'm.sender_id AS "senderId"',
  `COALESCE(u.name, m.sender_id) AS "senderName"`,
  "m.body",
  `to_char(m.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
].join(", ");

/** The one thread for a listing + buyer + seller, creating it when there is none. */
export async function getOrCreateConversation(listingId: string, buyerId: string, sellerId: string): Promise<ConversationRow> {
  const row = await dbOne<ConversationRow>(
    `INSERT INTO conversations (listing_id, buyer_id, seller_id) VALUES ($1, $2, $3)
     ON CONFLICT (listing_id, buyer_id, seller_id) DO NOTHING RETURNING ${CONVERSATION_COLS}`,
    [listingId, buyerId, sellerId],
  );
  if (row) return row;
  const existing = await dbOne<ConversationRow>(
    `SELECT ${CONVERSATION_COLS} FROM conversations WHERE listing_id = $1 AND buyer_id = $2 AND seller_id = $3`,
    [listingId, buyerId, sellerId],
  );
  if (!existing) throw new Error("Conversation was not created.");
  return existing;
}

export async function getConversation(id: string): Promise<ConversationRow | null> {
  try {
    return await dbOne<ConversationRow>(`SELECT ${CONVERSATION_COLS} FROM conversations WHERE id = $1`, [id]);
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** Every thread the user is in, newest message first. */
export async function listConversationsForUser(userId: string): Promise<ThreadPreview[]> {
  try {
    const rows = await dbQuery<ConversationRow>(
      `SELECT ${CONVERSATION_COLS} FROM conversations WHERE buyer_id = $1 OR seller_id = $1 ORDER BY last_message_at DESC NULLS LAST, created_at DESC`,
      [userId],
    );
    if (rows.length === 0) return [];
    const listingIds = [...new Set(rows.map((row) => row.listingId))];
    const otherIds = [...new Set(rows.map((row) => (row.buyerId === userId ? row.sellerId : row.buyerId)))];
    const thumbnails = await getListingPhotoUrls(listingIds).catch(() => new Map<string, string>());
    // Card names come from the in-memory catalog (same as the listing
    // page), not a table — there is no catalog_cards table.
    const catalog = getCatalog();
    const cardNameById = new Map(catalog.cards.map((card) => [card.id, card.name]));
    const listings = await dbQuery<{ id: string; cardId: string; printLabel: string | null; sellerName: string }>(
      `SELECT id, card_id AS "cardId", print_label AS "printLabel", seller_name AS "sellerName" FROM listings WHERE id = ANY($1)`,
      [listingIds],
    ).catch(() => [] as { id: string; cardId: string; printLabel: string | null; sellerName: string }[]);
    const listingById = new Map(listings.map((listing) => [listing.id, listing]));
    const names = await dbQuery<{ id: string; name: string | null }>(`SELECT id, name FROM users WHERE id = ANY($1)`, [otherIds]).catch(
      () => [] as { id: string; name: string | null }[],
    );
    const nameById = new Map(names.map((entry) => [entry.id, entry.name]));
    const lastByConversation = new Map<string, { body: string; senderId: string; createdAt: string }>();
    const lasts = await dbQuery<{ conversationId: string; body: string; senderId: string; createdAt: string }>(
      `SELECT DISTINCT ON (conversation_id) conversation_id AS "conversationId", body, sender_id AS "senderId",
              to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
       FROM messages WHERE conversation_id = ANY($1) ORDER BY conversation_id, created_at DESC`,
      [rows.map((row) => row.id)],
    ).catch(() => [] as { conversationId: string; body: string; senderId: string; createdAt: string }[]);
    for (const last of lasts) lastByConversation.set(last.conversationId, last);
    return rows.map((row) => {
      const isBuyer = row.buyerId === userId;
      const otherId = isBuyer ? row.sellerId : row.buyerId;
      const listing = listingById.get(row.listingId);
      const cardLabel = listing
        ? `${cardNameById.get(listing.cardId) ?? listing.cardId}${listing.printLabel ? ` · ${listing.printLabel}` : ""}`
        : row.listingId;
      const otherName = isBuyer ? (listing?.sellerName ?? nameById.get(otherId) ?? otherId) : (nameById.get(otherId) ?? otherId);
      const last = lastByConversation.get(row.id) ?? null;
      const lastReadAt = isBuyer ? row.buyerLastReadAt : row.sellerLastReadAt;
      const unread =
        last !== null && last.senderId !== userId && (lastReadAt === null || new Date(last.createdAt) > new Date(lastReadAt));
      return {
        ...row,
        otherId,
        otherName,
        cardLabel,
        thumbnailUrl: thumbnails.get(row.listingId) ?? null,
        lastMessageBody: last?.body ?? null,
        lastMessageSenderId: last?.senderId ?? null,
        lastMessageAt: last?.createdAt ?? row.lastMessageAt,
        unread,
      };
    });
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Messages in one thread, oldest first. Sender names come from users; an unknown id reads as the id itself. */
export async function listMessages(conversationId: string): Promise<MessageRow[]> {
  try {
    return await dbQuery<MessageRow>(
      `SELECT ${MESSAGE_COLS} FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.conversation_id = $1 ORDER BY m.created_at ASC, m.id ASC`,
      [conversationId],
    );
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** Send one message: insert it, bump the thread, and mark it read for the sender (they just wrote it). */
export async function postMessage(conversationId: string, senderId: string, body: string): Promise<MessageRow> {
  return dbTx(async (query) => {
    const inserted = await query<MessageRow>(
      `INSERT INTO messages (conversation_id, sender_id, body) VALUES ($1, $2, $3)
       RETURNING id, conversation_id AS "conversationId", sender_id AS "senderId", body, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
      [conversationId, senderId, body],
    );
    const row = inserted[0];
    if (!row) throw new Error("Message was not saved.");
    const conversations = await query<ConversationRow>(
      `UPDATE conversations SET last_message_at = now(), updated_at = now(),
        buyer_last_read_at = CASE WHEN buyer_id = $2 THEN now() ELSE buyer_last_read_at END,
        seller_last_read_at = CASE WHEN seller_id = $2 THEN now() ELSE seller_last_read_at END
       WHERE id = $1 RETURNING ${CONVERSATION_COLS}`,
      [conversationId, senderId],
    );
    if (conversations.length === 0) throw new Error("Conversation not found.");
    const names = await query<{ name: string | null }>(`SELECT name FROM users WHERE id = $1`, [senderId]);
    return { ...row, senderName: names[0]?.name ?? senderId };
  });
}

/** Mark one thread read for one participant. */
export async function markConversationRead(conversationId: string, userId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `UPDATE conversations SET
        buyer_last_read_at = CASE WHEN buyer_id = $1 THEN now() ELSE buyer_last_read_at END,
        seller_last_read_at = CASE WHEN seller_id = $1 THEN now() ELSE seller_last_read_at END
       WHERE id = $2 AND (buyer_id = $1 OR seller_id = $1) RETURNING id`,
      [userId, conversationId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

/** How many threads have an unread message for this user — the header badge, and the inbox's own count. */
export async function countUnreadThreads(userId: string): Promise<number> {
  try {
    const previews = await listConversationsForUser(userId);
    return previews.filter((preview) => preview.unread).length;
  } catch (error) {
    if (isDbNotSetupError(error)) return 0;
    throw error;
  }
}

/**
 * Seed a thread's first message from an inquiry, reusing the
 * inquiry's own UUID as the message id (exactly-once: ON CONFLICT
 * (id) DO NOTHING, so a retried inquiry POST never double-posts the
 * thread). Same backfill rule as migration 049, run live. Returns
 * false when the thread tables are not there yet (pre-049) — the
 * inquiry itself is already stored, so the caller just has no thread
 * to link to.
 */
export async function seedMessageFromInquiry(conversationId: string, inquiryId: string, senderId: string, body: string, createdAt: string): Promise<boolean> {
  try {
    return await dbTx(async (query) => {
      const inserted = await query<{ id: string }>(
        `INSERT INTO messages (id, conversation_id, sender_id, body, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [inquiryId, conversationId, senderId, body, createdAt],
      );
      if (inserted.length === 0) return true;
      await query(
        `UPDATE conversations SET last_message_at = GREATEST(COALESCE(last_message_at, $2), $2), updated_at = now(),
          buyer_last_read_at = CASE WHEN buyer_id = $3 THEN GREATEST(COALESCE(buyer_last_read_at, $2), $2) ELSE buyer_last_read_at END
         WHERE id = $1`,
        [conversationId, createdAt, senderId],
      );
      return true;
    });
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}
