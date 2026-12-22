import { dbOne, isDbNotSetupError } from "./db";

/**
 * Per-user preferences (slice 10, migration 017). Only one pref so
 * far: the sales-announcement consent — whether a sale announcement
 * may name the seller. Default FALSE: card + price, no name, until
 * the seller opts in on the account page. Reads degrade to false
 * when migration 017 is not applied yet; writes return false then,
 * and the account page says the database update is needed instead of
 * pretending the choice saved.
 */

export async function getAnnounceSellerName(userId: string): Promise<boolean> {
  try {
    const row = await dbOne<{ announce_seller_name: boolean }>(`SELECT announce_seller_name FROM user_preferences WHERE user_id = $1`, [userId]);
    return row?.announce_seller_name ?? false;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}

export async function setAnnounceSellerName(userId: string, value: boolean): Promise<boolean> {
  try {
    const row = await dbOne<{ user_id: string }>(
      `INSERT INTO user_preferences (user_id, announce_seller_name)
       VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET announce_seller_name = EXCLUDED.announce_seller_name, updated_at = now()
       RETURNING user_id`,
      [userId, value],
    );
    return row !== null;
  } catch (error) {
    if (isDbNotSetupError(error)) return false;
    throw error;
  }
}
