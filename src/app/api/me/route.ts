import { isAdminUser } from "@/lib/admin";
import { currentUser, discordConfigured, missingDiscord } from "@/lib/session";

export async function GET() {
  const user = await currentUser();
  const missing = missingDiscord();
  return Response.json(
    // isAdmin is computed server-side from ADMIN_DISCORD_USER_ID —
    // the header only renders the Admin link when this is true, so a
    // non-admin never sees the link. The id itself is never sent.
    { configured: discordConfigured(), missing, user, isAdmin: isAdminUser(user) },
    { headers: { "cache-control": "private, no-store" } },
  );
}
