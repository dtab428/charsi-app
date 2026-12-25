"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Flag } from "lucide-react";

/**
 * The bug-report form (?bug=1 on /support/tickets): what happened,
 * where it happened, and an optional screenshot. Photos upload to
 * Blob at submit time (POST /api/tickets/photos, same as order
 * tickets); the returned URLs ride along as hidden inputs so the
 * server action creates the ticket with its screenshot attached.
 * The form works without photos — a failed upload never blocks the
 * report, it just says so.
 */
export type BugReportFormProps = {
  createAction: (formData: FormData) => Promise<void>;
};

export function BugReportForm({ createAction }: BugReportFormProps) {
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [photoState, setPhotoState] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  async function onPhotosPicked(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setPhotoState(null);
    try {
      const form = new FormData();
      for (const file of Array.from(files).slice(0, 4)) form.append("photos", file);
      const response = await fetch("/api/tickets/photos", { method: "POST", body: form });
      const body = (await response.json().catch(() => null)) as { urls?: unknown; error?: unknown } | null;
      if (!response.ok || !body || !Array.isArray(body.urls)) {
        setPhotoState(typeof body?.error === "string" ? body.error : "Those photos didn’t upload. Try again.");
        return;
      }
      const urls = body.urls.filter((url): url is string => typeof url === "string");
      setPhotoUrls((current) => [...current, ...urls].slice(0, 4));
    } catch {
      setPhotoState("Those photos didn’t upload. Try again.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <form action={createAction} className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      {photoUrls.map((url) => (
        <input key={url} type="hidden" name="photoUrls" value={url} />
      ))}
      <p className="text-sm text-[#b3a694]">
        Found something broken? Tell us what happened and where — it lands as a ticket and Dan gets pinged about it. You can also report it
        from Discord with /report, or by DMing the bot.
      </p>
      <label className="flex w-full max-w-lg flex-col gap-1 text-sm text-[#f3ecdf]">
        What happened?
        <textarea
          name="message"
          maxLength={1000}
          required
          rows={4}
          placeholder="e.g. the card page jumps to the top when I change grades on my phone"
          className="rounded-xl border border-white/15 bg-[#14110e] px-3 py-2 text-sm text-[#f3ecdf]"
        />
      </label>
      <label className="flex w-full max-w-lg flex-col gap-1 text-sm text-[#f3ecdf]">
        Where did it happen? (optional)
        <input
          name="where"
          maxLength={200}
          placeholder="e.g. the Karen's Umbreon card page, on my phone"
          className="h-10 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf]"
        />
      </label>
      <div className="flex w-full max-w-lg flex-col gap-1 text-sm">
        <span className="text-[#f3ecdf]">Screenshot (optional)</span>
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          disabled={uploading}
          onChange={(event) => {
            void onPhotosPicked(event.target.files);
            event.target.value = "";
          }}
          className="text-sm text-[#b3a694]"
        />
        {uploading ? <span className="text-[#b3a694]">Uploading…</span> : null}
        {photoState ? <span className="text-[#ecd0ab]">{photoState}</span> : null}
        {photoUrls.length > 0 ? <span className="text-[#b3a694]">{photoUrls.length} screenshot{photoUrls.length === 1 ? "" : "s"} attached.</span> : null}
      </div>
      <div>
        <Button type="submit" disabled={uploading}>
          <Flag className="size-4 shrink-0" aria-hidden />
          Report the bug
        </Button>
      </div>
    </form>
  );
}
