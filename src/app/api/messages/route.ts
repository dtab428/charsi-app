import { dbErrorResponse, guardAuthed, noStore } from "@/lib/market-guard";
import { listConversationsForUser } from "@/lib/conversations-store";

/** My threads, newest message first — the inbox list. */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "messages");
  if ("response" in checked) return checked.response;
  try {
    const threads = await listConversationsForUser(checked.user.id);
    const unreadThreads = threads.filter((thread) => thread.unread).length;
    return Response.json({ threads, unreadThreads }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
