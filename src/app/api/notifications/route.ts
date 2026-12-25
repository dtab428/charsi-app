import { dbErrorResponse, guardAuthed, noStore, readBody } from "@/lib/market-guard";
import { countUnreadNotifications, listNotifications, markAllNotificationsRead, markNotificationRead } from "@/lib/notifications";

/**
 * The notification feed API (slice 22, spec §25). The bell reads this
 * for its unread count + recent list; the notification center page
 * reads the full list. Everything here is the signed-in user's own
 * feed — a user can never read or mark another user's notifications.
 */
export async function GET(request: Request) {
  const checked = await guardAuthed(request, "notifications");
  if ("response" in checked) return checked.response;
  try {
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const unreadOnly = url.searchParams.get("unread") === "1";
    const [notifications, unreadCount] = await Promise.all([
      listNotifications(checked.user.id, { limit: Number.isFinite(limit) ? limit : 50, unreadOnly }),
      countUnreadNotifications(checked.user.id),
    ]);
    return Response.json({ notifications, unreadCount }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}

/**
 * Mark one notification read ({ id }) or the whole feed read
 * ({ allRead: true }). Returns how many were marked.
 */
export async function PATCH(request: Request) {
  const checked = await guardAuthed(request, "notifications");
  if ("response" in checked) return checked.response;
  const input = await readBody(request);
  if (!input) return Response.json({ error: "That wasn’t readable." }, { status: 400 });
  try {
    if (input.allRead === true) {
      const marked = await markAllNotificationsRead(checked.user.id);
      return Response.json({ marked }, { headers: noStore });
    }
    if (typeof input.id !== "string" || !input.id) {
      return Response.json({ error: "Send an id, or allRead: true." }, { status: 400 });
    }
    const marked = await markNotificationRead(checked.user.id, input.id);
    return Response.json({ marked: marked ? 1 : 0 }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
