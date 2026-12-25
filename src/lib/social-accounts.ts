import { dbOne, dbQuery, isDbNotSetupError } from "./db";

/**
 * Social account connections (spec §36, Dan Dec 25 ~01:20am).
 *
 * One Charsi user is one Discord id (users.id). Social identities link
 * onto that row — never a second account. Migration 018 reserved
 * users.linked_identities JSONB for this; the connected_accounts table
 * (migration 046) is the source of truth and supersedes it.
 *
 * NO OAuth tokens are stored anywhere here. Verification is by claim
 * code — a code the seller posts publicly on the account — not by
 * keeping a login. There is no token custody decision yet, and storing
 * user OAuth tokens in Neon plaintext would be the wrong default.
 *
 * Every DB function is best-effort for a missing migration 046: it
 * returns null / false / an empty list instead of throwing (the
 * notifications.ts pattern). A genuinely unavailable database still
 * propagates DatabaseUnavailableError so the caller can answer 503.
 */

export type SocialProvider = "reddit" | "instagram" | "x" | "facebook" | "ebay";

export const SOCIAL_PROVIDERS: {
  id: SocialProvider;
  label: string;
  placeholder: string;
  /** What verification can do today, in plain words for the UI. */
  verifyNote: string;
}[] = [
  {
    id: "reddit",
    label: "Reddit",
    placeholder: "u/yourname",
    verifyNote: "Put your claim code in your Reddit profile description — Charsi checks it once the Reddit app is connected (free). Until then, Dan reviews your claim.",
  },
  {
    id: "instagram",
    label: "Instagram",
    placeholder: "@yourname",
    verifyNote: "Instagram needs an app key before Charsi can check your bio — until then, Dan reviews your claim.",
  },
  {
    id: "x",
    label: "X (Twitter)",
    placeholder: "@yourname",
    verifyNote: "X needs a paid API key before Charsi can check your bio — until then, Dan reviews your claim.",
  },
  {
    id: "facebook",
    label: "Facebook",
    placeholder: "facebook.com/yourname",
    verifyNote: "Facebook needs an app key before Charsi can check your profile — until then, Dan reviews your claim.",
  },
  {
    id: "ebay",
    label: "eBay",
    placeholder: "your-ebay-username",
    verifyNote: "Charsi checks that the eBay seller exists; Dan confirms it is yours before a claim goes live.",
  },
];

/** The admin gate — same convention as the admin panel: one Discord id. */
export function isAdminUserId(userId: string | null | undefined): boolean {
  const admin = process.env.ADMIN_DISCORD_USER_ID?.trim();
  return Boolean(admin && userId && userId === admin);
}

export type ConnectedAccountStatus = "pending" | "verified" | "failed";

export type ConnectedAccount = {
  id: string;
  userId: string;
  provider: SocialProvider;
  /** Normalized handle (lowercased, @ / u/ stripped) — the match key. */
  handle: string;
  /** Handle as the user typed it, for display. */
  displayHandle: string;
  status: ConnectedAccountStatus;
  claimCode: string;
  connectedAt: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
};

const ACCOUNT_COLS = [
  'id::text AS "id"',
  'user_id AS "userId"',
  'provider AS "provider"',
  'handle AS "handle"',
  'display_handle AS "displayHandle"',
  'status AS "status"',
  'claim_code AS "claimCode"',
  `to_char(connected_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "connectedAt"`,
  `to_char(verified_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "verifiedAt"`,
  `to_char(last_checked_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "lastCheckedAt"`,
].join(", ");

type AccountDbRow = {
  id: string;
  userId: string;
  provider: string;
  handle: string;
  displayHandle: string;
  status: string;
  claimCode: string;
  connectedAt: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
};

function rowToAccount(row: AccountDbRow): ConnectedAccount {
  return {
    id: row.id,
    userId: row.userId,
    provider: row.provider as SocialProvider,
    handle: row.handle,
    displayHandle: row.displayHandle,
    status: row.status as ConnectedAccountStatus,
    claimCode: row.claimCode,
    connectedAt: row.connectedAt,
    verifiedAt: row.verifiedAt,
    lastCheckedAt: row.lastCheckedAt,
  };
}

/** Pure: normalize a handle to the match key, or null when it is not a handle at all. */
export function normalizeHandle(provider: SocialProvider, raw: string): string | null {
  let handle = raw.trim();
  // A pasted profile URL resolves to its last path segment.
  if (/^https?:\/\//i.test(handle)) {
    try {
      const path = new URL(handle).pathname.replace(/\/+$/, "");
      const last = path.split("/").filter(Boolean).pop() ?? "";
      handle = last;
    } catch {
      return null;
    }
  }
  handle = handle.replace(/^@/, "").replace(/^u\//i, "").trim();
  if (provider === "reddit") {
    // Reddit usernames: 3–20 chars, letters/numbers/_/-, never start with -.
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{2,19}$/.test(handle)) return null;
  } else if (provider === "instagram" || provider === "x") {
    // Instagram: 1–30, letters/numbers/./_; X: 1–15, letters/numbers/_.
    const max = provider === "x" ? 15 : 30;
    if (!new RegExp(`^[A-Za-z0-9._]{1,${max}}$`).test(handle)) return null;
    if (handle.startsWith(".") || handle.endsWith(".")) return null;
  } else if (provider === "facebook") {
    // Facebook profile slug or numeric id.
    if (!/^[A-Za-z0-9.]{5,50}$/.test(handle)) return null;
  } else {
    // eBay user IDs: 6+ chars, letters/numbers plus - _ .
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{5,63}$/.test(handle)) return null;
  }
  return handle.toLowerCase();
}

/** Pure: the claim code — CHARSI- + 6 chars from an unambiguous alphabet. */
export function generateClaimCode(random: () => number = Math.random): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i += 1) code += alphabet[Math.floor(random() * alphabet.length)];
  return `CHARSI-${code}`;
}

/** Pure: does this public text contain the claim code (case-insensitive)? */
export function claimCodeInText(code: string, text: string | null | undefined): boolean {
  if (!text || !code) return false;
  return text.toUpperCase().includes(code.toUpperCase());
}

/** Pure: which social source does this URL belong to, if any? */
export function providerFromUrl(rawUrl: string): SocialProvider | null {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "").replace(/^old\./, "");
    if (host === "reddit.com") return "reddit";
    if (host === "instagram.com") return "instagram";
    if (host === "x.com" || host === "twitter.com") return "x";
    if (host === "facebook.com" || host === "fb.com") return "facebook";
    if (/^ebay\.[a-z]{2,}(\.[a-z]{2,})?$/.test(host)) return "ebay";
    return null;
  } catch {
    return null;
  }
}

/**
 * Pure: pull the source-native post/item id out of a URL, or null when
 * the URL is not a recognizable post link for that provider.
 * X: x.com/<user>/status/<id> · Instagram: instagram.com/p/<code> ·
 * Reddit: reddit.com/r/<sub>/comments/<id>/ · Facebook:
 * facebook.com/<user>/posts/<id> or /photo/?fbid=<id> · eBay:
 * ebay.com/itm/<id>.
 */
export function parseSocialUrl(rawUrl: string): { provider: SocialProvider; postId: string } | null {
  const provider = providerFromUrl(rawUrl);
  if (!provider) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const path = url.pathname;
  let match: RegExpMatchArray | null = null;
  if (provider === "x") match = path.match(/\/status\/(\d+)/);
  else if (provider === "instagram") match = path.match(/\/p\/([A-Za-z0-9_-]+)/) ?? path.match(/\/reel\/([A-Za-z0-9_-]+)/);
  else if (provider === "reddit") match = path.match(/\/comments\/([A-Za-z0-9]+)/);
  else if (provider === "facebook") match = path.match(/\/posts\/(\d+)/) ?? path.match(/\/photo\.php\?fbid=(\d+)/);
  else if (provider === "ebay") match = path.match(/\/itm\/(\d+)/);
  const postId = match?.[1] ?? (provider === "facebook" ? url.searchParams.get("fbid") : null);
  if (!postId) return null;
  return { provider, postId };
}

/** List one user's connected accounts, newest first. Empty when 037 is not applied. */
export async function listConnectedAccounts(userId: string): Promise<ConnectedAccount[]> {
  try {
    const rows = await dbQuery<AccountDbRow>(
      `SELECT ${ACCOUNT_COLS} FROM connected_accounts WHERE user_id = $1 ORDER BY connected_at DESC`,
      [userId],
    );
    return rows.map(rowToAccount);
  } catch (error) {
    if (isDbNotSetupError(error)) return [];
    throw error;
  }
}

/** The verified connection for a (provider, handle), or null. Handles match case-insensitively. */
export async function findVerifiedAccountForHandle(
  provider: SocialProvider,
  handle: string,
): Promise<ConnectedAccount | null> {
  const normalized = normalizeHandle(provider, handle);
  if (!normalized) return null;
  try {
    const row = await dbOne<AccountDbRow>(
      `SELECT ${ACCOUNT_COLS} FROM connected_accounts
        WHERE provider = $1 AND handle = $2 AND status = 'verified' LIMIT 1`,
      [provider, normalized],
    );
    return row ? rowToAccount(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/** One of the user's own connected accounts, by provider + handle. Null when it isn't theirs (or the tables aren't there yet). */
export async function getConnectedAccount(
  userId: string,
  provider: SocialProvider,
  handle: string,
): Promise<ConnectedAccount | null> {
  const normalized = normalizeHandle(provider, handle);
  if (!normalized) return null;
  try {
    const row = await dbOne<AccountDbRow>(
      `SELECT ${ACCOUNT_COLS} FROM connected_accounts WHERE user_id = $1 AND provider = $2 AND handle = $3 LIMIT 1`,
      [userId, provider, normalized],
    );
    return row ? rowToAccount(row) : null;
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}

/**
 * Connect a handle to a user. Returns the row, or { error } when the
 * handle is invalid, already connected to someone else, or the user
 * already has it. A handle belongs to one Charsi user platform-wide
 * (UNIQUE (provider, handle)) — first claim wins; disputes go to Dan.
 * The new row is `pending` with a fresh claim code; verification is a
 * separate step (verifyAccount).
 */
export async function connectAccount(
  userId: string,
  provider: SocialProvider,
  rawHandle: string,
): Promise<{ account: ConnectedAccount } | { error: string }> {
  const handle = normalizeHandle(provider, rawHandle);
  if (!handle) return { error: "That doesn't look like a valid handle for that platform." };
  const displayHandle = rawHandle.trim().replace(/^https?:\/\//i, "").slice(0, 80);
  try {
    const existing = await dbOne<{ user_id: string; status: string }>(
      `SELECT user_id, status FROM connected_accounts WHERE provider = $1 AND handle = $2`,
      [provider, handle],
    );
    if (existing) {
      if (existing.user_id === userId) return { error: "You already connected that account." };
      return { error: "That account is already connected to another Charsi user — if it is yours, talk to Dan." };
    }
    const code = generateClaimCode();
    const row = await dbOne<AccountDbRow>(
      `INSERT INTO connected_accounts (user_id, provider, handle, display_handle, status, claim_code)
       VALUES ($1, $2, $3, $4, 'pending', $5)
       RETURNING ${ACCOUNT_COLS}`,
      [userId, provider, handle, displayHandle, code],
    );
    if (!row) return { error: "That didn't save right now." };
    return { account: rowToAccount(row) };
  } catch (error) {
    if (isDbNotSetupError(error)) return { error: "Connected accounts need the database update (migration 046) before they can be saved." };
    throw error;
  }
}

/** Unlink one of the user's own connected accounts. */
export async function unlinkAccount(userId: string, accountId: string): Promise<boolean> {
  try {
    const rows = await dbQuery<{ id: string }>(
      `DELETE FROM connected_accounts WHERE id = $1 AND user_id = $2 RETURNING id`,
      [accountId, userId],
    );
    return rows.length > 0;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Verification — claim code in a public place the account owner controls.
// ---------------------------------------------------------------------------

export type VerifyOutcome =
  | { status: "verified" }
  | { status: "pending"; reason: "needs-key" | "needs-review" | "code-not-found" | "not-found" };

const REDDIT_TOKEN_URL = "https://www.reddit.com/api/v1/access_token";

/** Reddit client-credentials token (free app, read-only). Null when unconfigured. Exported for the Reddit collector. */
export async function redditAppToken(): Promise<string | null> {
  const id = process.env.REDDIT_CLIENT_ID;
  const secret = process.env.REDDIT_CLIENT_SECRET;
  if (!id || !secret) return null;
  try {
    const response = await fetch(REDDIT_TOKEN_URL, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
        "user-agent": "charsi/1.0",
      },
      body: new URLSearchParams({ grant_type: "client_credentials" }),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { access_token?: string };
    return typeof payload.access_token === "string" ? payload.access_token : null;
  } catch {
    return null;
  }
}

export function redditConfigured(): boolean {
  return Boolean(process.env.REDDIT_CLIENT_ID && process.env.REDDIT_CLIENT_SECRET);
}

/**
 * Reddit verification: the claim code must be in the user's Reddit
 * profile description (the profile subreddit's public_description),
 * read through the official API. Without the Reddit app configured
 * there is no readable source, so verification is impossible and the
 * account stays pending.
 */
export async function checkRedditClaimCode(handle: string, code: string): Promise<VerifyOutcome> {
  const token = await redditAppToken();
  if (!token) return { status: "pending", reason: "needs-key" };
  try {
    const response = await fetch(`https://oauth.reddit.com/user/${encodeURIComponent(handle)}/about`, {
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${token}`, "user-agent": "charsi/1.0" },
    });
    if (response.status === 404) return { status: "pending", reason: "not-found" };
    if (!response.ok) return { status: "pending", reason: "code-not-found" };
    const payload = (await response.json()) as {
      data?: { subreddit?: { public_description?: string } };
    };
    const description = payload.data?.subreddit?.public_description ?? "";
    return claimCodeInText(code, description)
      ? { status: "verified" }
      : { status: "pending", reason: "code-not-found" };
  } catch {
    return { status: "pending", reason: "code-not-found" };
  }
}

/**
 * eBay verification (best-effort, no key): the public seller page
 * proves the username exists — it does NOT prove ownership, so a
 * found seller still needs admin review before a claim goes live.
 */
export async function checkEbaySellerExists(handle: string): Promise<boolean> {
  try {
    const response = await fetch(`https://www.ebay.com/usr/${encodeURIComponent(handle)}`, {
      signal: AbortSignal.timeout(10_000),
      headers: { "user-agent": "charsi/1.0", accept: "text/html" },
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Run verification for one of the user's own connected accounts.
 * Reddit: claim code in the profile description (needs the Reddit app).
 * eBay: existence check only — ownership still needs admin review.
 * Instagram / X / Facebook: no public read exists without a key, so
 * verification is impossible here — the claim goes to admin review.
 * A successful check flips the row to `verified`; anything else leaves
 * it pending and reports why.
 */
export async function verifyAccount(
  userId: string,
  accountId: string,
): Promise<{ account: ConnectedAccount } | { error: string; reason?: "needs-key" | "needs-review" | "code-not-found" | "not-found" }> {
  try {
    const row = await dbOne<AccountDbRow>(
      `SELECT ${ACCOUNT_COLS} FROM connected_accounts WHERE id = $1 AND user_id = $2`,
      [accountId, userId],
    );
    if (!row) return { error: "That connected account isn't yours." };
    const account = rowToAccount(row);
    if (account.status === "verified") return { account };
    let outcome: VerifyOutcome;
    if (account.provider === "reddit") {
      outcome = await checkRedditClaimCode(account.handle, account.claimCode);
    } else if (account.provider === "ebay") {
      const exists = await checkEbaySellerExists(account.handle);
      outcome = exists ? { status: "pending", reason: "needs-review" } : { status: "pending", reason: "not-found" };
    } else {
      outcome = { status: "pending", reason: "needs-review" };
    }
    await dbQuery(
      `UPDATE connected_accounts SET last_checked_at = now() WHERE id = $1`,
      [accountId],
    ).catch(() => []);
    if (outcome.status !== "verified") {
      const message =
        outcome.reason === "needs-key"
          ? "Reddit verification needs the Reddit app connected first — until then, Dan reviews your claim."
          : outcome.reason === "needs-review"
            ? "Charsi can't check that platform itself yet — your claim goes to Dan for review."
            : outcome.reason === "not-found"
              ? "Charsi couldn't find that account on the platform — check the handle."
              : "The claim code isn't in your profile description yet — add it, then try again.";
      return { error: message, reason: outcome.reason };
    }
    const updated = await dbOne<AccountDbRow>(
      `UPDATE connected_accounts SET status = 'verified', verified_at = now(), last_checked_at = now()
        WHERE id = $1 RETURNING ${ACCOUNT_COLS}`,
      [accountId],
    );
    if (!updated) return { error: "That didn't save right now." };
    return { account: rowToAccount(updated) };
  } catch (error) {
    if (isDbNotSetupError(error)) return { error: "Connected accounts need the database update (migration 046) first." };
    throw error;
  }
}
