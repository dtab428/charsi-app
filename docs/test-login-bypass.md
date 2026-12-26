# Test-only login bypass

Dan, Dec 25, 2026: the cloud test browser cannot do his Discord passkey,
so testing the signed-in Desk was locked out. The bypass lets a
**preview deployment (or local dev)** treat the visitor as a fake test
user — temporarily, for testing only. **It must never work on
production, and production always requires a real Discord login.**

## How it works

`src/lib/session.ts` — `testBypassEnabled()` + `testBypassUser()`:

- The bypass is active only when **both** hold:
  1. `CHARSI_TEST_BYPASS=1` (or `"true"`) is set in the environment.
  2. The deployment is **not production**: `VERCEL_ENV` is not
     `"production"`, and a non-Vercel host is not running
     `NODE_ENV=production`.
- `currentUser()` returns the fake test user only when the bypass is
  active; otherwise it behaves exactly as before (real session cookie
  or `null`, which shows the landing page).
- The fake user is `{ id: "100000000000000001", name: "Test User",
  provider: "discord" }` — a clearly-fake id, never a real Discord
  account and never the admin id (`ADMIN_DISCORD_USER_ID`), so it
  cannot reach the admin panel or anyone's real data.

## Why NODE_ENV alone does not decide

Vercel preview deployments run with `NODE_ENV=production`. The
production signal on Vercel is `VERCEL_ENV` (`"production"` |
`"preview"` | `"development"`), which Vercel sets itself and which
cannot be overridden by a project variable. A self-hosted host with
no `VERCEL_ENV` falls back to `NODE_ENV`.

## Enabling it for a preview test

In Vercel, project Settings → Environment Variables, add
`CHARSI_TEST_BYPASS=1` with the scope set to **Preview only**
(never Production, never Development unless you mean it). Redeploy
the preview. The Desk (`/`) then renders signed-in as the test user.

To turn it off, delete the variable (or set it to `0`) and redeploy.
Nothing in the code ever sets this variable — it only reads it.

## What the bypass is (and isn't) for now

Dec 25, 2026: the Desk itself no longer needs the bypass — since the
same day's no-login Desk change, `/` renders the Desk for every
visitor, signed in or signed out, and the core list interaction
(typing, matching, dropdown, pulling cards, sales/comp read) works
with no session at all. The bypass is only for testing the actions
that still need an account: saving to a collection or wishlist, and
anything else that writes to the account. Those run as the fake test
user, never as a real account.

The flag is set on Preview (Dec 25, 2026, `CHARSI_TEST_BYPASS=1`,
Preview only, never Production). Env vars apply at deploy time, so
an existing preview deployment built before the flag was set does not
pick it up — the next preview deploy does.

## Safety checks

- `src/lib/session.test.ts` pins the gate from every angle:
  off by default, on for preview + flag, on for local dev + flag,
  **refused on Vercel production even with the flag set**, refused
  on a self-hosted production host even with the flag set, junk flag
  values do not open it, and the bypass user is the documented fake
  id. If any of these ever weaken, the tests fail first.
- Before any production deploy, confirm `CHARSI_TEST_BYPASS` is
  absent (or `0`) in the Production environment. The gate refuses
  production regardless, but the variable must never live there.
