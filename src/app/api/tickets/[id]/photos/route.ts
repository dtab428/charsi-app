import { dbErrorResponse, guardWrite, noStore, readBody } from "@/lib/market-guard";
import { defaultTicketStore } from "@/lib/tickets";
import { ticketPhotoFiles, uploadTicketPhotos } from "@/lib/ticket-photos";

/**
 * Attach evidence photos to an open ticket (migration 036). Two
 * shapes, one route:
 * - multipart with `photos`: upload to Blob and attach the URLs.
 * - JSON { urls: [...] }: attach already-uploaded Blob URLs.
 * Only the reporter or a support admin may attach, and only while
 * the ticket is open. Answers { urls } — the ticket's full photo
 * list after the attach.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const checked = await guardWrite(request, "ticket-photos");
  if ("response" in checked) return checked.response;
  try {
    const ticket = await defaultTicketStore.get(id);
    if (!ticket) return Response.json({ error: "No ticket like that." }, { status: 404 });
    const admin = await defaultTicketStore.isAdmin(checked.user.id);
    if (ticket.reporterId !== checked.user.id && !admin) {
      return Response.json({ error: "That ticket isn’t yours." }, { status: 403 });
    }
    if (ticket.status === "closed") return Response.json({ error: "That ticket is closed." }, { status: 409 });
    const contentType = request.headers.get("content-type") ?? "";
    let urls: string[];
    if (contentType.includes("multipart/form-data")) {
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return Response.json({ error: "Those photos didn’t come through." }, { status: 400 });
      }
      const result = await uploadTicketPhotos(ticketPhotoFiles(form));
      if ("error" in result) {
        const unconfigured = result.error.startsWith("Photo uploads need a Vercel Blob store");
        return Response.json({ error: result.error, ...(unconfigured ? { unconfigured: true } : {}) }, { status: unconfigured ? 503 : 400 });
      }
      urls = result.urls;
    } else {
      const input = await readBody(request);
      if (!input || !Array.isArray(input.urls)) return Response.json({ error: "Send photos or a urls list." }, { status: 400 });
      urls = input.urls.filter((url): url is string => typeof url === "string" && url.startsWith("https://")).slice(0, 4);
      if (urls.length === 0) return Response.json({ error: "Send photos or a urls list." }, { status: 400 });
    }
    const attached = await defaultTicketStore.addPhotos(id, urls);
    if (!attached) return Response.json({ error: "Those photos didn’t attach — migration 036 may not be applied yet." }, { status: 503 });
    return Response.json({ urls: await defaultTicketStore.listPhotos(id) }, { status: 201, headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
