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

## Deploy (Fly.io free tier)

Needs Dan's Fly.io account + a card on file (free plan: $5/mo usage;
a shared-cpu-1x 256MB machine is $2.19/mo, inside the $5 — but
crossing $5 bills the whole month, so watch the dashboard). Without a
card the allowance is $1/7 days and machines stop after 5 minutes,
which is not viable for an always-on gateway.

```bash
fly auth login
fly apps create charsi-gateway   # first time only
fly secrets set DISCORD_BOT_TOKEN=<redacted>
# from the repo root — the Dockerfile copies the whole repo tree
fly deploy --ha=false
fly logs   # expect "gateway.ready" with the bot user id
```

Secrets are set with `fly secrets set`, never committed. `SITE_ORIGIN`
defaults to `https://charsi-app.vercel.app` (set in fly.toml).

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
