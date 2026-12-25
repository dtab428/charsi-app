/**
 * A seller's Discord username — the @handle buyers and sellers use to
 * actually find each other on Discord. The users row stores it from
 * sign-in (migration 043); before that, or when the row has none yet,
 * it is read live from Discord. Best-effort, never throws, and never
 * returns the raw user id as a handle — null when unknown.
 */
import { dbOne } from "./db";
import { fetchDiscordHandle } from "./discord";

export async function getSellerUsername(sellerId: string): Promise<string | null> {
  try {
    const row = await dbOne<{ username: string | null }>(`SELECT username FROM users WHERE id = $1`, [sellerId]);
    const stored = row?.username?.trim() ?? "";
    if (stored) return stored;
  } catch {
    // Pre-043 database (no username column) or a read failure — fall
    // through to the live Discord lookup below.
  }
  return fetchDiscordHandle(sellerId);
}
