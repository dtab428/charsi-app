import { dbErrorResponse, guardAuthed, noStore } from "@/lib/market-guard";
import { deleteSavedSearch } from "@/lib/notifications";

type Params = Promise<{ id: string }>;

export async function DELETE(request: Request, { params }: { params: Params }) {
  const { id } = await params;
  const checked = await guardAuthed(request, "saved-searches");
  if ("response" in checked) return checked.response;
  try {
    const deleted = await deleteSavedSearch(checked.user.id, id);
    if (!deleted) return Response.json({ error: "No saved search like that." }, { status: 404 });
    return Response.json({ deleted: true }, { headers: noStore });
  } catch (error) {
    return dbErrorResponse(error);
  }
}
