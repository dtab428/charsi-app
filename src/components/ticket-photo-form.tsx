"use client";

import { useState } from "react";

/**
 * Attach evidence photos to an open ticket, from the ticket page:
 * front, back, and close-ups of the item as received. Uploads go
 * straight to the ticket's photo route (multipart) and the page
 * refreshes to show them. Only the reporter or an admin sees this
 * form — the page decides that, this component only uploads.
 */
export function TicketPhotoForm({ ticketId }: { ticketId: string }) {
  const [state, setState] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  async function onPicked(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setState(null);
    try {
      const form = new FormData();
      for (const file of Array.from(files).slice(0, 4)) form.append("photos", file);
      const response = await fetch(`/api/tickets/${ticketId}/photos`, { method: "POST", body: form });
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      if (!response.ok) {
        setState(typeof body?.error === "string" ? body.error : "Those photos didn’t attach. Try again.");
        return;
      }
      window.location.reload();
    } catch {
      setState("Those photos didn’t attach. Try again.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="mt-3 flex flex-col gap-1 text-sm">
      <span className="text-[#f3ecdf]">Add photos of the item as received</span>
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        disabled={uploading}
        onChange={(event) => {
          void onPicked(event.target.files);
          event.target.value = "";
        }}
        className="text-sm text-[#b3a694]"
      />
      {uploading ? <span className="text-[#b3a694]">Uploading…</span> : null}
      {state ? <span className="text-[#ecd0ab]">{state}</span> : null}
    </div>
  );
}
