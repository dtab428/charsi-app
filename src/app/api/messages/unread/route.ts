import { dbErrorResponse, guardAuthed, noStore } from "@/lib/market-guard";
import { countUnreadThreads } from "@/lib/conversations-store";

/** How many threads have an unread message — the header badge. It is the same count the inbox shows, by construction. */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "messages");
  if ("response" in checked) return checked.response;
  try {
    const unreadThreads = await countUnreadThreads(checked.user.id);
    return Response.json({ unreadThreads }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
