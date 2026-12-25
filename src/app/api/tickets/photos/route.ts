import { guardWrite } from "@/lib/market-guard";
import { ticketPhotoFiles, uploadTicketPhotos } from "@/lib/ticket-photos";

export const runtime = "nodejs";

/**
 * Upload ticket evidence photos to Vercel Blob (migration 036).
 * POST multipart with up to 4 `photos` (JPEG, PNG or WebP, 700 KB
 * each). Answers { urls }. The new-ticket form uploads here at
 * submit time and hands the URLs to the ticket creation, so the
 * ticket can be created with its photos attached. Until a Blob
 * store is connected this answers 503 — the ticket form still works
 * without photos, and says so.
 */
export async function POST(request: Request) {
  const checked = await guardWrite(request, "ticket-photos");
  if ("response" in checked) return checked.response;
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
  return Response.json({ urls: result.urls }, { status: 201 });
}
