/**
 * Server-only reads for public seller profiles. Routes and server
 * components call these; nothing here is imported by client code.
 * A missing users table (pre-migration 018) reads as "unknown seller",
 * never an error page — the profile falls back to the listings.
 */
import { dbOne, isDbNotSetupError } from "./db";
import type { SellerUserRow } from "./seller-profile";

export async function getSellerUserRow(id: string): Promise<SellerUserRow | null> {
  try {
    const row = await dbOne<{
      id: string;
      name: string;
      avatar_url: string | null;
      first_seen_at: string | null;
    }>(
      `SELECT id, name, avatar_url, to_char(first_seen_at, 'YYYY-MM-DD') AS first_seen_at FROM users WHERE id = $1`,
      [id],
    );
    if (!row) return null;
    // The username lives on its own column (migration 044) — read it
    // separately so a pre-044 database still returns the row (name,
    // avatar, member-since) instead of nothing.
    let username: string | null = null;
    try {
      const userRow = await dbOne<{ username: string | null }>(`SELECT username FROM users WHERE id = $1`, [id]);
      username = userRow?.username?.trim() ? userRow.username : null;
    } catch {
      // Pre-044: no username column yet.
    }
    return {
      id: row.id,
      name: row.name,
      avatarUrl: row.avatar_url,
      username,
      memberSince: row.first_seen_at,
    };
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}
