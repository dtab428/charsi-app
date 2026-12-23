import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Outbound webhooks (slice 16, spec §16.3). Charsi emits signed events
 * so an external consumer — a server's storefront, a seller's own
 * backend — can react to a sale, a subscription renewal, or a
 * cancellation without polling.
 *
 * Events: `sale.completed` (a Charsi order flipped unpaid → paid — the
 * Stripe webhook and the API confirm path both funnel through one
 * dedupe key per order, so a redelivery never emits twice),
 * `subscription.renewed` / `subscription.cancelled` (Stripe reports
 * them; Charsi records them only — billing state is slice 12's state
 * machine, and this slice never creates a subscription, charge, or
 * payout).
 *
 * Delivery: HMAC-SHA256 over `timestamp.body`, sent as
 * `X-Charsi-Signature: sha256=…` with `X-Charsi-Event` and
 * `X-Charsi-Timestamp` headers, so the receiver can verify the payload
 * with the endpoint secret shown once at registration. A delivery is
 * retried at most 3 times (5 min, then 30 min) by the daily
 * /api/cron/webhook-deliveries sweep; after that it stays `failed`
 * with its last error recorded — failures are logged, never silently
 * dropped.
 *
 * §25 seam (slice 22): the single place a delivery failure is noted
 * is `deliverAttempt` below (event type `webhook.delivery_failed`);
 * `emitCharsiWebhook` is the single place each event type is emitted.
 * No notifications table, feed, or bell is built in this slice.
 */

export const CHARSI_WEBHOOK_EVENTS = ["sale.completed", "subscription.renewed", "subscription.cancelled"] as const;
export type CharsiWebhookEventType = (typeof CHARSI_WEBHOOK_EVENTS)[number];

export const MAX_DELIVERY_ATTEMPTS = 3;
/** Backoff after each failed attempt: 5 minutes, then 30 minutes. */
const RETRY_BACKOFF_MS = [5 * 60_000, 30 * 60_000];
const SIGNATURE_TOLERANCE_SECONDS = 300;

export type WebhookEndpointRow = {
  id: string;
  sellerId: string;
  guildId: string | null;
  url: string;
  secret: string;
  events: string[];
  active: boolean;
  createdAt: string;
};

export type WebhookEndpointPublic = Omit<WebhookEndpointRow, "secret">;

export type WebhookEventRow = {
  id: string;
  eventType: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type WebhookDeliveryRow = {
  id: string;
  endpointId: string;
  eventId: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
  updatedAt: string;
};

export type DueDelivery = {
  delivery: WebhookDeliveryRow;
  endpointUrl: string;
  endpointSecret: string;
  eventPayload: Record<string, unknown>;
  eventType: string;
};

/** Pure: the signature for a payload — `sha256=<hex HMAC over "timestamp.body">`. */
export function signWebhookPayload(secret: string, timestampSeconds: number, body: string): string {
  const hmac = createHmac("sha256", secret).update(`${timestampSeconds}.${body}`, "utf8").digest("hex");
  return `sha256=${hmac}`;
}

/**
 * Pure: verify a received signature. The timestamp must be within 5
 * minutes of now (replay protection); the comparison is constant-time.
 */
export function verifyWebhookSignature(
  secret: string,
  timestampSeconds: number,
  body: string,
  signature: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!Number.isFinite(timestampSeconds) || Math.abs(nowSeconds - timestampSeconds) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = signWebhookPayload(secret, timestampSeconds, body);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Pure: is this event type one Charsi emits? */
export function isCharsiWebhookEvent(value: string): value is CharsiWebhookEventType {
  return (CHARSI_WEBHOOK_EVENTS as readonly string[]).includes(value);
}

/** Pure: the next retry time after a failed attempt (null = no more retries). */
export function nextRetryAt(attempts: number, nowMs: number): number | null {
  if (attempts >= MAX_DELIVERY_ATTEMPTS) return null;
  return nowMs + (RETRY_BACKOFF_MS[attempts - 1] ?? RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1]);
}

/** Pure: build the payload object for an event — the same shape every receiver gets. The id is the event's stable dedupe key, so the payload stored in webhook_events is byte-identical to the body delivered (receivers verify against it). */
export function buildWebhookPayload(eventId: string, eventType: CharsiWebhookEventType, data: Record<string, unknown>, createdAt: string = new Date().toISOString()): Record<string, unknown> {
  return { id: eventId, type: eventType, createdAt, data };
}

export type CharsiWebhookStore = {
  recordEvent(eventType: string, dedupeKey: string, payload: Record<string, unknown>): Promise<{ id: string; isNew: boolean }>;
  listEndpoints(eventType: string): Promise<WebhookEndpointRow[]>;
  createDelivery(endpointId: string, eventId: string): Promise<WebhookDeliveryRow>;
  listDueDeliveries(limit: number): Promise<DueDelivery[]>;
  markDelivery(id: string, patch: { status: "delivered" | "failed"; attempts: number; lastStatus: number | null; lastError: string | null; nextAttemptAt: Date | null }): Promise<void>;
  getEvent(id: string): Promise<WebhookEventRow | null>;
  registerEndpoint(input: { sellerId: string; guildId: string | null; url: string; secret: string; events: string[] }): Promise<WebhookEndpointRow>;
  listEndpointsForSeller(sellerId: string): Promise<WebhookEndpointRow[]>;
  deleteEndpoint(id: string, sellerId: string): Promise<boolean>;
};

const ENDPOINT_COLS = [
  "id",
  'seller_id AS "sellerId"',
  'guild_id AS "guildId"',
  "url",
  "secret",
  "events",
  "active",
  'created_at AS "createdAt"',
].join(", ");

/** The Postgres store. A missing migration 024 reads as "nothing to deliver" — never a throw into a payment path. */
export const pgCharsiWebhookStore: CharsiWebhookStore = {
  async recordEvent(eventType, dedupeKey, payload) {
    const row = await dbOne<{ id: string }>(
      `INSERT INTO webhook_events (event_type, dedupe_key, payload) VALUES ($1, $2, $3)
       ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
      [eventType, dedupeKey, JSON.stringify(payload)],
    );
    if (row) return { id: row.id, isNew: true };
    const existing = await dbOne<{ id: string }>(`SELECT id FROM webhook_events WHERE dedupe_key = $1`, [dedupeKey]);
    if (!existing) throw new Error("Webhook event could not be recorded.");
    return { id: existing.id, isNew: false };
  },
  async listEndpoints(eventType) {
    try {
      return await dbQuery<WebhookEndpointRow>(
        `SELECT ${ENDPOINT_COLS} FROM webhook_endpoints WHERE active = TRUE AND $1 = ANY (events)`,
        [eventType],
      );
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },
  async createDelivery(endpointId, eventId) {
    const row = await dbOne<WebhookDeliveryRow>(
      `INSERT INTO webhook_deliveries (endpoint_id, event_id) VALUES ($1, $2)
       ON CONFLICT (endpoint_id, event_id) DO NOTHING
       RETURNING id, endpoint_id AS "endpointId", event_id AS "eventId", status, attempts,
         last_status AS "lastStatus", last_error AS "lastError",
         next_attempt_at AS "nextAttemptAt", created_at AS "createdAt", updated_at AS "updatedAt"`,
      [endpointId, eventId],
    );
    if (row) return row;
    const existing = await dbOne<WebhookDeliveryRow>(
      `SELECT id, endpoint_id AS "endpointId", event_id AS "eventId", status, attempts,
         last_status AS "lastStatus", last_error AS "lastError",
         next_attempt_at AS "nextAttemptAt", created_at AS "createdAt", updated_at AS "updatedAt"
       FROM webhook_deliveries WHERE endpoint_id = $1 AND event_id = $2`,
      [endpointId, eventId],
    );
    if (!existing) throw new Error("Webhook delivery could not be recorded.");
    return existing;
  },
  async listDueDeliveries(limit) {
    try {
      return await dbQuery<DueDelivery>(
        `SELECT d.id AS "deliveryId", d.endpoint_id AS "endpointId", d.event_id AS "eventId",
           d.status, d.attempts, d.last_status AS "lastStatus", d.last_error AS "lastError",
           d.next_attempt_at AS "nextAttemptAt", d.created_at AS "createdAt", d.updated_at AS "updatedAt",
           e.url AS "endpointUrl", e.secret AS "endpointSecret",
           ev.payload AS "eventPayload", ev.event_type AS "eventType"
         FROM webhook_deliveries d
         JOIN webhook_endpoints e ON e.id = d.endpoint_id
         JOIN webhook_events ev ON ev.id = d.event_id
         WHERE d.status <> 'delivered' AND d.attempts < $2 AND d.next_attempt_at <= now()
         ORDER BY d.next_attempt_at ASC LIMIT $1`,
        [limit, MAX_DELIVERY_ATTEMPTS],
      ).then((rows) =>
        // The select aliases flatten the join; re-shape into DueDelivery.
        (rows as unknown as Record<string, unknown>[]).map((r) => ({
          delivery: {
            id: r.deliveryId as string,
            endpointId: r.endpointId as string,
            eventId: r.eventId as string,
            status: r.status as WebhookDeliveryRow["status"],
            attempts: r.attempts as number,
            lastStatus: r.lastStatus as number | null,
            lastError: r.lastError as string | null,
            nextAttemptAt: r.nextAttemptAt as string,
            createdAt: r.createdAt as string,
            updatedAt: r.updatedAt as string,
          },
          endpointUrl: r.endpointUrl as string,
          endpointSecret: r.endpointSecret as string,
          eventPayload: r.eventPayload as Record<string, unknown>,
          eventType: r.eventType as string,
        })),
      );
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },
  async markDelivery(id, patch) {
    await dbQuery(
      `UPDATE webhook_deliveries
       SET status = $2, attempts = $3, last_status = $4, last_error = $5,
         next_attempt_at = COALESCE($6, next_attempt_at), updated_at = now()
       WHERE id = $1`,
      [id, patch.status, patch.attempts, patch.lastStatus, patch.lastError, patch.nextAttemptAt?.toISOString() ?? null],
    );
  },
  async getEvent(id) {
    try {
      return await dbOne<WebhookEventRow>(
        `SELECT id, event_type AS "eventType", dedupe_key AS "dedupeKey", payload, created_at AS "createdAt" FROM webhook_events WHERE id = $1`,
        [id],
      );
    } catch (error) {
      if (isDbNotSetupError(error)) return null;
      throw error;
    }
  },
  async registerEndpoint(input) {
    const row = await dbOne<WebhookEndpointRow>(
      `INSERT INTO webhook_endpoints (seller_id, guild_id, url, secret, events)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${ENDPOINT_COLS}`,
      [input.sellerId, input.guildId, input.url, input.secret, input.events],
    );
    if (!row) throw new Error("Webhook endpoint could not be registered.");
    return row;
  },
  async listEndpointsForSeller(sellerId) {
    try {
      return await dbQuery<WebhookEndpointRow>(`SELECT ${ENDPOINT_COLS} FROM webhook_endpoints WHERE seller_id = $1 ORDER BY created_at DESC`, [sellerId]);
    } catch (error) {
      if (isDbNotSetupError(error)) return [];
      throw error;
    }
  },
  async deleteEndpoint(id, sellerId) {
    try {
      const rows = await dbQuery<{ id: string }>(`DELETE FROM webhook_endpoints WHERE id = $1 AND seller_id = $2 RETURNING id`, [id, sellerId]);
      return rows.length > 0;
    } catch (error) {
      if (isDbNotSetupError(error)) return false;
      throw error;
    }
  },
};

/** Strip the signing secret before an endpoint row leaves the server. */
export function publicWebhookEndpoint(row: WebhookEndpointRow): WebhookEndpointPublic {
  return {
    id: row.id,
    sellerId: row.sellerId,
    guildId: row.guildId,
    url: row.url,
    events: row.events,
    active: row.active,
    createdAt: row.createdAt,
  };
}

/**
 * Register an endpoint for a seller (or a server — guildId set).
 * The returned `secret` is the ONLY time it exists in plain text
 * outside the store: the seller pastes it into their receiver to
 * verify signatures. Reads never return it.
 */
export async function registerWebhookEndpoint(
  sellerId: string,
  input: { url: string; events?: string[]; guildId?: string | null },
  store: CharsiWebhookStore = pgCharsiWebhookStore,
): Promise<{ row: WebhookEndpointPublic; secret: string }> {
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    throw new Error("Give a full https URL for the endpoint.");
  }
  if (parsed.protocol !== "https:") throw new Error("Give a full https URL for the endpoint.");
  const events = (input.events ?? []).filter(isCharsiWebhookEvent);
  const wanted = events.length > 0 ? events : [...CHARSI_WEBHOOK_EVENTS];
  const secret = randomBytes(32).toString("hex");
  const row = await store.registerEndpoint({ sellerId, guildId: input.guildId ?? null, url: parsed.toString(), secret, events: wanted });
  return { row: publicWebhookEndpoint(row), secret };
}

export type EmitDeps = {
  store?: CharsiWebhookStore;
  fetchImpl?: typeof fetch;
  nowMs?: number;
};

export type EmitResult = { emitted: boolean; eventId?: string; deliveries?: number; reason?: string };

/**
 * Emit one event — the single funnel per event type. The dedupe key
 * makes emission exactly-once per event (a sale's order id, a
 * subscription's Stripe id + event): a redelivered Stripe webhook or
 * a re-run API confirm records nothing the second time. Delivery is
 * attempted immediately, best-effort; a failed first attempt is left
 * for the retry sweep. Never throws into a payment path — a webhook
 * problem must not fail an order.
 */
export async function emitCharsiWebhook(
  eventType: CharsiWebhookEventType,
  dedupeKey: string,
  data: Record<string, unknown>,
  deps: EmitDeps = {},
): Promise<EmitResult> {
  const store = deps.store ?? pgCharsiWebhookStore;
  const nowMs = deps.nowMs ?? Date.now();
  try {
    // The payload is built before the insert, keyed by the dedupe key,
    // so the stored payload and the delivered body are identical.
    const payload = buildWebhookPayload(dedupeKey, eventType, data, new Date(nowMs).toISOString());
    const recorded = await store.recordEvent(eventType, dedupeKey, payload);
    if (!recorded.isNew) return { emitted: false, reason: "duplicate" };
    const endpoints = await store.listEndpoints(eventType);
    let deliveries = 0;
    for (const endpoint of endpoints) {
      const delivery = await store.createDelivery(endpoint.id, recorded.id);
      deliveries += 1;
      await deliverAttempt(delivery, endpoint.url, endpoint.secret, payload, { store, fetchImpl: deps.fetchImpl, nowMs }).catch(() => undefined);
    }
    return { emitted: true, eventId: recorded.id, deliveries };
  } catch (error) {
    if (isDbNotSetupError(error)) return { emitted: false, reason: "not-setup" };
    return { emitted: false, reason: "error" };
  }
}

/**
 * One delivery attempt. §25 seam: this is the single place a delivery
 * failure is noted — event type `webhook.delivery_failed` — so slice
 * 22 wires its emission in here without hunting call sites. The
 * failure itself is recorded on the delivery row (attempts, last
 * status, last error, next retry); after 3 attempts it stays failed.
 */
export async function deliverAttempt(
  delivery: WebhookDeliveryRow,
  endpointUrl: string,
  endpointSecret: string,
  payload: Record<string, unknown>,
  deps: { store: CharsiWebhookStore; fetchImpl?: typeof fetch; nowMs?: number },
): Promise<boolean> {
  const nowMs = deps.nowMs ?? Date.now();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const body = JSON.stringify(payload);
  const timestampSeconds = Math.floor(nowMs / 1000);
  const attempts = delivery.attempts + 1;
  let ok = false;
  let lastStatus: number | null = null;
  let lastError: string | null = null;
  try {
    const response = await fetchImpl(endpointUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-charsi-event": String(payload.type ?? ""),
        "x-charsi-timestamp": String(timestampSeconds),
        "x-charsi-signature": signWebhookPayload(endpointSecret, timestampSeconds, body),
      },
      body,
      signal: AbortSignal.timeout(8_000),
    });
    lastStatus = response.status;
    ok = response.status >= 200 && response.status < 300;
    if (!ok) lastError = `HTTP ${response.status}`;
  } catch (error) {
    lastError = error instanceof Error ? error.message.slice(0, 500) : "delivery failed";
  }
  const next = ok ? null : nextRetryAt(attempts, nowMs);
  await deps.store
    .markDelivery(delivery.id, {
      status: ok ? "delivered" : "failed",
      attempts,
      lastStatus,
      lastError,
      // A delivered row never retries; a finally-failed row keeps its
      // next_attempt_at at now so the sweep's attempts < 3 guard is the
      // only thing that stops it.
      nextAttemptAt: next === null ? new Date(nowMs) : new Date(next),
    })
    .catch(() => undefined);
  return ok;
}

/** The retry sweep: deliver every due, not-yet-delivered row (bounded attempts). One bad endpoint never stops the sweep. */
export async function retryWebhookDeliveries(deps: EmitDeps = {}): Promise<{ retried: number; delivered: number; failed: number }> {
  const store = deps.store ?? pgCharsiWebhookStore;
  const nowMs = deps.nowMs ?? Date.now();
  let retried = 0;
  let delivered = 0;
  let failed = 0;
  let due: DueDelivery[];
  try {
    due = await store.listDueDeliveries(50);
  } catch (error) {
    if (isDbNotSetupError(error)) return { retried: 0, delivered: 0, failed: 0 };
    throw error;
  }
  for (const item of due) {
    retried += 1;
    const ok = await deliverAttempt(item.delivery, item.endpointUrl, item.endpointSecret, item.eventPayload, {
      store,
      fetchImpl: deps.fetchImpl,
      nowMs,
    }).catch(() => false);
    if (ok) delivered += 1;
    else failed += 1;
  }
  return { retried, delivered, failed };
}
