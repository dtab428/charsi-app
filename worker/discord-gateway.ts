/**
 * Charsi Discord gateway worker — the instant import path (Dec 24)
 * plus natural-language replies (Dec 24 ~11:52pm).
 *
 * The bot is IN the server, so it sees a post the instant it's
 * posted. This worker holds the Discord gateway WebSocket, listens
 * for MESSAGE_CREATE, and runs each post through the same shared
 * import runner the 15-minute pull uses — a post becomes a draft on
 * the site immediately, instead of waiting for a pull run. The pull
 * stays as the backstop for what the gateway misses (downtime,
 * pre-join posts, edits). After the import step, an addressed
 * message (bot mentioned, "charsi" lead, or any DM) gets a
 * natural-language answer in-channel, from the same lookups the
 * slash commands use plus the general-AI agent
 * (`src/lib/discord-gateway-nl.ts`). After that, a post in a channel
 * named `fakes` is logged to Fake Watch and answered in-channel
 * about what was posted, never with a fake/real verdict
 * (`src/lib/discord-fakes-reply.ts`). This worker is THE gateway
 * entrypoint: never run a second gateway connection.
 *
 * No discord.js, no new dependencies — plain WebSocket (Node 22
 * global) + REST, the same transport as the rest of the bot code.
 * No Message Content intent either: the dispatch carries no content
 * without it, so the handlers fetch each message back over REST,
 * which always includes content.
 *
 * Run: `npm run gateway` (tsx). Needs DISCORD_BOT_TOKEN,
 * DATABASE_URL, and GEMINI_API_KEY (for vision/slicer enrichment).
 * Vercel cannot hold a WebSocket, so this runs on its own always-on
 * host — a small VM, a container, or any supervisor that restarts
 * it on exit. It exits non-zero after repeated identify failures so
 * the supervisor restarts it.
 */

import { getCatalog } from "@/lib/catalog";
import { handleGatewayMessageCreate } from "@/lib/discord-gateway";
import { handleGatewayNaturalLanguage } from "@/lib/discord-gateway-nl";
import { handleFakesChannelMessage } from "@/lib/discord-fakes-reply";
import { sendWishlistDMsForDrafts } from "@/lib/discord-import-run";
import { createMemoryListingFlowStore } from "@/lib/discord-listing-flow";

const DISCORD_API = "https://discord.com/api/v10";
// GUILDS (1) + GUILD_MESSAGES (512) + DIRECT_MESSAGES (4096). The
// DM intent is what lets the bot hear DMs at all — the bug-report
// intake lives in DMs (src/lib/bug-report-dm.ts), so without it a
// user DMing "I found a bug..." would never reach the handler.
// MESSAGE_CONTENT is deliberately NOT requested — the handler
// fetches each message back over REST, which always includes
// content. DIRECT_MESSAGES is not a privileged intent.
const INTENTS = 1 | 512 | 4096;
const HEARTBEAT_SLACK_MS = 5_000;
const MAX_CONSECUTIVE_FAILURES = 5;

function log(level: "info" | "warn" | "error", event: string, extra: Record<string, unknown> = {}): void {
  // Structured JSON lines — a supervisor can ship these anywhere.
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, event, ...extra }));
}

function env(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    log("error", "gateway.missing-env", { name });
    process.exit(1);
  }
  return value;
}

type GatewayPayload = {
  op: number;
  d?: Record<string, unknown> & {
    session_id?: string;
    heartbeat_interval?: number;
    url?: string;
    resumable?: boolean;
  };
  s?: number | null;
  t?: string | null;
};

async function fetchGatewayUrl(token: string): Promise<string> {
  const response = await fetch(`${DISCORD_API}/gateway/bot`, {
    headers: { authorization: `Bot ${token}`, accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Discord gateway/bot answered ${response.status}`);
  const payload = (await response.json()) as { url?: string };
  if (!payload.url) throw new Error("Discord gateway/bot returned no url");
  return `${payload.url}?v=10&encoding=json`;
}

async function main(): Promise<void> {
  const token = env("DISCORD_BOT_TOKEN");
  if (!process.env.DATABASE_URL?.trim()) {
    log("error", "gateway.missing-env", { name: "DATABASE_URL" });
    process.exit(1);
  }
  const origin = process.env.APP_ORIGIN?.trim() || "https://charsi-app.vercel.app";
  const catalog = getCatalog();
  log("info", "gateway.start", { cards: catalog.cards.length, origin });

  let sessionId: string | null = null;
  let resumeUrl: string | null = null;
  let seq: number | null = null;
  let socket: WebSocket | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let lastHeartbeatAck = Date.now();
  let consecutiveFailures = 0;
  let shuttingDown = false;
  // Dispatches run one at a time so two events never draft the same
  // post concurrently; throughput is a few posts a minute at most.
  let queue: Promise<void> = Promise.resolve();

  const stopHeartbeat = () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  };

  const sendHeartbeat = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ op: 1, d: seq }));
    // A missed ack past the interval + slack means the connection is
    // dead even if the socket looks open — reconnect with resume.
    const sinceAck = Date.now() - lastHeartbeatAck;
    if (sinceAck > HEARTBEAT_SLACK_MS * 4) {
      log("warn", "gateway.heartbeat-missed", { sinceAckMs: sinceAck });
      socket.close(4000, "heartbeat missed");
    }
  };

  const startHeartbeat = (intervalMs: number) => {
    stopHeartbeat();
    lastHeartbeatAck = Date.now();
    sendHeartbeat();
    heartbeatTimer = setInterval(sendHeartbeat, intervalMs);
  };

  const identify = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({
        op: 2,
        d: {
          token,
          intents: INTENTS,
          properties: { os: "linux", browser: "Charsi Gateway", device: "Charsi Gateway" },
          presence: { activities: [{ name: "for cards to draft", type: 3 }], status: "online", afk: false },
        },
      }),
    );
  };

  const resume = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (!sessionId) return identify();
    socket.send(JSON.stringify({ op: 6, d: { token, session_id: sessionId, seq } }));
  };

  // The bot's own user id (from READY) — natural-language replies
  // need it to spot mentions and to never answer themselves.
  let botUserId: string | null = null;
  // Listing-walkthrough state, held in memory for the worker's life
  // (a restart drops an in-progress walkthrough; the user restarts).
  const flowStore = createMemoryListingFlowStore();

  const handleDispatch = (payload: GatewayPayload) => {
    if (typeof payload.s === "number") seq = payload.s;
    if (payload.t === "READY") {
      sessionId = (payload.d?.session_id as string | undefined) ?? sessionId;
      resumeUrl = (payload.d?.resume_gateway_url as string | undefined) ?? resumeUrl;
      botUserId = ((payload.d as { user?: { id?: unknown } } | undefined)?.user?.id as string | undefined) ?? botUserId;
      log("info", "gateway.ready", { sessionId: sessionId ? `${sessionId.slice(0, 8)}…` : null, botUserId });
      return;
    }
    if (payload.t === "RESUMED") {
      log("info", "gateway.resumed");
      return;
    }
    if (payload.t !== "MESSAGE_CREATE") return;
    const event = payload.d as unknown as Parameters<typeof handleGatewayMessageCreate>[0]["event"];
    if (!event || typeof event.id !== "string" || typeof event.channel_id !== "string") return;
    queue = queue
      .then(async () => {
        const started = Date.now();
        const result = await handleGatewayMessageCreate({ catalog, event, origin });
        if (result.outcome === "bug-report") {
          log("info", "gateway.message.bug-report", { messageId: event.id, channelId: event.channel_id });
        } else if (result.outcome === "drafted" || result.drafted > 0) {
          const dms = await sendWishlistDMsForDrafts({ catalog, origin, draftedListings: result.draftedListings });
          log("info", "gateway.message.drafted", {
            messageId: event.id,
            channelId: event.channel_id,
            drafted: result.drafted,
            failed: result.failed,
            wishlistDmSent: dms.sent,
            ms: Date.now() - started,
          });
        } else if (result.outcome === "failed") {
          log("warn", "gateway.message.failed", { messageId: event.id, channelId: event.channel_id, failed: result.failed });
        }
        // ignored-bot / ignored-dm / ignored-channel / already-imported
        // / skipped (chatter) are silent — the pull's backstop covers
        // anything the gateway deliberately skipped.
        //
        // Natural-language replies run AFTER the import, in the same
        // serial queue: a sell post drafts even if the reply fails,
        // and an addressed question is answered in-channel. The NL
        // handler itself decides addressing (mention / "charsi" lead
        // / DM) and ignores everything else, so most messages cost
        // it nothing. A DM's import outcome is "ignored-dm" — the
        // reply is the whole point there.
        const nl = await handleGatewayNaturalLanguage(
          {
            event: event as unknown as Parameters<typeof handleGatewayNaturalLanguage>[0]["event"],
            botUserId,
            origin,
          },
          { flowStore },
        );
        if (nl.outcome === "replied") {
          log("info", "gateway.message.nl-replied", { messageId: event.id, channelId: event.channel_id, ms: Date.now() - started });
        } else if (nl.outcome === "fetch-failed" || nl.outcome === "reply-failed") {
          log("warn", "gateway.message.nl-failed", { messageId: event.id, channelId: event.channel_id, outcome: nl.outcome, error: nl.error });
        }
        // #fakes-channel replies run AFTER the import and the
        // natural-language reply, in the same serial queue: a post in
        // a channel named "fakes" is logged to Fake Watch and
        // answered in-channel about what was posted — never with a
        // fake/real verdict (there is no detector yet). The handler
        // decides by channel name, so most messages cost it one
        // cached guild channel lookup and nothing else.
        const fakes = await handleFakesChannelMessage({
          catalog,
          event: event as unknown as Parameters<typeof handleFakesChannelMessage>[0]["event"],
          botUserId,
          origin,
        });
        if (fakes.outcome === "replied") {
          log("info", "gateway.message.fakes-replied", { messageId: event.id, channelId: event.channel_id, ms: Date.now() - started });
        } else if (fakes.outcome === "log-failed") {
          log("warn", "gateway.message.fakes-log-failed", { messageId: event.id, channelId: event.channel_id, ms: Date.now() - started });
        } else if (fakes.outcome === "fetch-failed" || fakes.outcome === "reply-failed") {
          log("warn", "gateway.message.fakes-failed", { messageId: event.id, channelId: event.channel_id, outcome: fakes.outcome, error: fakes.error });
        }
      })
      .catch((error) => {
        log("error", "gateway.message.error", { messageId: event.id, error: error instanceof Error ? error.message : String(error) });
      });
  };

  const connect = async (attemptResume: boolean): Promise<void> => {
    if (shuttingDown) return;
    let url: string;
    try {
      url = attemptResume && resumeUrl ? resumeUrl : await fetchGatewayUrl(token);
    } catch (error) {
      consecutiveFailures += 1;
      log("error", "gateway.url-failed", { failures: consecutiveFailures, error: error instanceof Error ? error.message : String(error) });
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        log("error", "gateway.giving-up", { failures: consecutiveFailures });
        process.exit(1);
      }
      setTimeout(() => void connect(attemptResume), backoffMs(consecutiveFailures));
      return;
    }
    const ws = new WebSocket(url);
    socket = ws;
    ws.onopen = () => {
      log("info", "gateway.connected", { resume: attemptResume && sessionId !== null });
    };
    ws.onmessage = (message) => {
      let payload: GatewayPayload;
      try {
        payload = JSON.parse(String(message.data)) as GatewayPayload;
      } catch {
        return;
      }
      if (payload.op === 10) {
        // HELLO: start heartbeating, then identify or resume.
        const interval = payload.d?.heartbeat_interval ?? 41_250;
        startHeartbeat(interval);
        if (attemptResume && sessionId) resume();
        else identify();
        return;
      }
      if (payload.op === 11) {
        lastHeartbeatAck = Date.now();
        return;
      }
      if (payload.op === 1) {
        sendHeartbeat();
        return;
      }
      if (payload.op === 7) {
        // Discord asks for a reconnect — resume on the new socket.
        ws.close(4000, "reconnect requested");
        return;
      }
      if (payload.op === 9) {
        // Invalid session: resumable=false means start over.
        const resumable = payload.d?.resumable === true;
        stopHeartbeat();
        setTimeout(() => void connect(resumable), resumable ? 1_000 : 5_000);
        return;
      }
      if (payload.op === 0) handleDispatch(payload);
    };
    ws.onclose = (event) => {
      stopHeartbeat();
      if (shuttingDown) return;
      const clean = event.code === 1000;
      log("warn", "gateway.closed", { code: event.code, reason: event.reason || undefined, clean });
      consecutiveFailures = clean ? 0 : consecutiveFailures + 1;
      if (!clean && consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        log("error", "gateway.giving-up", { failures: consecutiveFailures });
        process.exit(1);
      }
      // 4004 (bad token) and 4014 (disallowed intent) never recover
      // by reconnecting — exit so the supervisor's restart is visible
      // instead of a silent reconnect loop.
      if (event.code === 4004 || event.code === 4014) {
        log("error", "gateway.fatal-close", { code: event.code, reason: event.reason || undefined });
        process.exit(1);
      }
      setTimeout(() => void connect(true), backoffMs(consecutiveFailures));
    };
    ws.onerror = () => {
      // onclose carries the detail; this just keeps the error from
      // surfacing as an unhandled event.
    };
  };

  const backoffMs = (failures: number): number => Math.min(30_000, 1_000 * 2 ** Math.max(0, failures - 1));

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("info", "gateway.shutdown");
    stopHeartbeat();
    try {
      socket?.close(1000, "shutting down");
    } catch {
      // Already closed.
    }
    setTimeout(() => process.exit(0), 500);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await connect(false);
}

main().catch((error) => {
  log("error", "gateway.fatal", { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
