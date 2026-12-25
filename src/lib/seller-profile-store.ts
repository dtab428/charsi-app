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
    return {
      id: row.id,
      name: row.name,
      avatarUrl: row.avatar_url,
      memberSince: row.first_seen_at,
    };
  } catch (error) {
    if (isDbNotSetupError(error)) return null;
    throw error;
  }
}
