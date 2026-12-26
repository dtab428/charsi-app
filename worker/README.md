# Charsi Discord gateway worker

The bot's ears and its instant import path. The interactions endpoint
(`/api/discord/interactions`) only hears slash commands and buttons;
plain messages never reach it, so this worker holds the one persistent
websocket to Discord's gateway. Each `MESSAGE_CREATE` runs the shared
import runner first (a post becomes a draft immediately, same as the
15-minute pull), then — when the bot is mentioned or clearly addressed
(`@Charsi ...`, `Charsi, ...`, or any DM) — answers in-channel with
the same lookups the slash commands use plus the general-AI agent
(`src/lib/discord-gateway-nl.ts`), then — in a channel named `fakes` —
logs the post to Fake Watch and answers in-channel about what was
posted, never with a fake/real verdict (`src/lib/discord-fakes-reply.ts`). It is THE gateway entrypoint: never
run a second gateway connection (two connections get duplicate events
and could double-reply).

## Design notes

- No Message Content intent by design: the dispatch carries no content
  without it, so addressed messages are fetched back over REST (REST
  message objects always include content). The worker asks for
  DIRECT_MESSAGES so DM events arrive at all.
- Replies are ordinary channel messages (no reply reference, no
  ephemeral flag), so they are visible in the channel and importable
  like any other message — that is what the digest mock conversation
  counts on (Dan, Dec 25 ~00:12am).
- Listing-walkthrough state lives in memory in the worker; a restart
  drops an in-progress walkthrough and the user restarts it.
- Heartbeat, resume (op 6), reconnect (op 7) and invalid-session (op 9)
  handling with backoff, so a dropped connection comes back on its own.
  4004 (bad token) and 4014 (disallowed intent) exit non-zero so the
  supervisor's restart is visible instead of a silent reconnect loop.

## Deploy (Railway Free — no card)

Fly.io is OUT: its free allowance needs a card on file, which the
free-only rule forbids (Dec 25). Render Free is out too as a worker:
Render offers no free plan for background workers, and a free web
service sleeps after 15 minutes without *inbound* traffic — outbound
Discord traffic does not count, so the gateway would sleep and never
wake. Railway Free is the host: $0/mo, no card, $5/mo usage credit,
and free services sleep only after 5–10 minutes without *outbound*
traffic — the gateway's Discord heartbeat (every ~41s) is outbound,
so it should stay awake, at ~$1–2/mo inside the credit. Watch usage
in the Railway dashboard; if the credit ever runs out the service
suspends until next month (the 15-minute pull still imports, just
not instantly). If Railway ever stops working, the backup is Render
Free as a *web* service — that needs a small code change first (an
HTTP health endpoint bound to `$PORT`, plus an external pinger such
as UptimeRobot hitting it every 5 minutes), because a free web
service only stays awake on inbound traffic.

Railway setup (dashboard, no CLI needed):

1. New project → Deploy from GitHub repo → dtab428/charsi-app.
2. New service — the `railway.toml` at the repo root already points
   the Docker build at `worker/Dockerfile` (repo root is the build
   context — the Dockerfile copies the whole tree).
3. Variables (service → Variables): `DISCORD_BOT_TOKEN`,
   `DATABASE_URL` (both required), `GEMINI_API_KEY`,
   `COMPSAPI_KEY`, `REEFAPI_KEY` (optional), `SITE_ORIGIN`
   (default `https://charsi-app.vercel.app`). Secrets are set in
   the dashboard, never committed. `DISCORD_BOT_TOKEN` is the same
   token as in Vercel; `DATABASE_URL` the same Neon URL.
4. Deploy. Railway builds the image and starts it; the Dockerfile's
   CMD runs `npx tsx worker/discord-gateway.ts`. Logs should show
   `gateway.ready` with the bot user id.

One gateway only: never run a second copy (two connections get
duplicate events and could double-reply).

## Run locally

```bash
DISCORD_BOT_TOKEN=<redacted> DATABASE_URL=<redacted> npm run gateway
```

## Env vars

| Var | Required | Notes |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | yes | The bot token — must be fresh; a stale token is rejected with 401 at startup. |
| `DATABASE_URL` | yes | Same Neon URL the web app uses (import + favorites/watch lookups). |
| `GEMINI_API_KEY` | no | `/ask` answers + vision/slicer enrichment; without it, ask replies say the key isn't set. |
| `COMPSAPI_KEY` | no | `/popcount` lookups. |
| `REEFAPI_KEY` | no | `/popcount` fallback. |
| `SITE_ORIGIN` | no | Links in replies; default `https://charsi-app.vercel.app`. |

## Verify

In the test server (never LowPopping), in a channel the bot can see:

- `@Charsi what's the pop count on Karen's Umbreon PSA 8?` → pop-count answer in-channel.
- `pop count Karen's Umbreon PSA 8` in a DM with the bot → same answer.
- `what's the pop count PSA 8 Karen's Umbreon` typed plainly in a channel, no mention → same answer (Dan, Dec 25 ~01:47am).
- An unaddressed message that's just chatter (`Karen's Umbreon is expensive`) → no reply.
- A sale post in an opted-in channel → draft on the site immediately.
- A post in a channel named `fakes` in the test server → a
  `gateway.message.fakes-replied` line in the worker logs, the post
  logged on /fake-watch, and an in-channel reply identifying the card
  (never a fake/real verdict). Live check needs Dan to post a real
  card there.
