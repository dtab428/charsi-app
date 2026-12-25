"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Save, Search } from "lucide-react";
import { ImportPreviewSkeleton } from "@/components/skeletons";
import { money } from "@/lib/format";

type Preview = {
  post: { id: string; title: string; author: string; permalink: string; pictures: string[]; selftext: string };
  matches: { cardId: string; name: string; setName: string; number: string; printedTotal: number; printSlug: string; kind: "raw" | "graded"; company: string | null; grade: string | null }[];
  priceCents: number | null;
  note: string;
};

/** Prototype import form: paste a Reddit post URL, review what Charsi reads from it, confirm to save a draft. Nothing is published or posted to Reddit. */
export function ImportRedditForm() {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [matchIndex, setMatchIndex] = useState(0);
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function callApi(body: Record<string, unknown>) {
    const response = await fetch("/api/imports/reddit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const payload = (await response.json().catch(() => ({}))) as { error?: string; preview?: Preview; listing?: { id: string }; url?: string };
    if (!response.ok) throw new Error(payload.error ?? "That didn’t work.");
    return payload;
  }

  async function previewPost(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const payload = await callApi({ postUrl: url });
      if (!payload.preview) throw new Error("No preview came back.");
      setPreview(payload.preview);
      setMatchIndex(0);
      setPrice(payload.preview.priceCents != null ? (payload.preview.priceCents / 100).toFixed(2) : "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That didn’t work.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDraft() {
    if (!preview) return;
    const cents = Math.round(Number(price) * 100);
    if (!Number.isFinite(cents) || cents < 50 || cents > 10_000_000) {
      setError("Enter a price between $0.50 and $100,000.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const payload = await callApi({ postUrl: url, confirm: true, matchIndex, priceCents: cents });
      router.push(payload.url ?? "/listings");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That didn’t work.");
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <form onSubmit={previewPost} className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h2 className="text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Reddit post</h2>
        <label className="text-sm text-[#b3a694]">
          Paste a link to your r/pkmntcgtrades post
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            inputMode="url"
            placeholder="https://www.reddit.com/r/pkmntcgtrades/comments/abc123/title/"
            className="mt-1.5 h-11 w-full rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
          />
        </label>
        <div>
          <Button type="submit" disabled={busy || !url.trim()}>
            <Search className="size-4 shrink-0" aria-hidden />
            {busy ? "Reading…" : "Read the post"}
          </Button>
        </div>
        <p className="text-xs leading-relaxed text-[#b3a694]">
          Prototype: Charsi reads the post’s title, price, and pictures and drafts a listing for you to review. The draft is never published on its own, and
          nothing is posted back to Reddit.
        </p>
      </form>

      {error ? <p className="rounded-2xl border border-[#e8a0a0]/40 bg-[#2a1a1a] p-4 text-sm text-[#e8a0a0]">{error}</p> : null}

      {busy && !preview ? <ImportPreviewSkeleton /> : null}

      {preview ? (
        <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
          <div>
            <p className="font-serif text-xl leading-tight text-[#f3ecdf]">{preview.post.title}</p>
            <p className="mt-1 text-xs text-[#b3a694]">
              u/{preview.post.author} ·{" "}
              <a href={preview.post.permalink} target="_blank" rel="noreferrer" className="text-[#ecd0ab] hover:underline">
                Open the post on Reddit
              </a>
            </p>
          </div>
          {preview.post.pictures.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {preview.post.pictures.map((src) => (
                <img key={src} src={src} alt="Post photo" className="aspect-[120/168] w-20 rounded-md bg-[#2a241e] object-cover" />
              ))}
            </div>
          ) : null}
          {preview.matches.length > 0 ? (
            <div>
              <p className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Cards read from the title</p>
              <ul className="flex flex-col gap-2">
                {preview.matches.map((match, index) => (
                  <li key={match.cardId + match.printSlug}>
                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <input type="radio" name="import-match" checked={matchIndex === index} onChange={() => setMatchIndex(index)} />
                      <span className="text-[#f3ecdf]">
                        {match.name} · {match.setName} {match.number}
                        {match.printedTotal ? `/${match.printedTotal}` : ""} · {match.printSlug}
                      </span>
                      <span className="text-[#b3a694]">{match.kind === "graded" && match.company && match.grade ? `${match.company} ${match.grade}` : "Raw"}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-sm text-[#b3a694]">No card was read from the title.</p>
          )}
          {preview.note ? <p className="text-sm leading-relaxed text-[#b3a694]">{preview.note}</p> : null}
          <label className="flex items-center gap-2 text-sm">
            <span className="text-[#b3a694]">Price $</span>
            <input
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              inputMode="decimal"
              placeholder="10.00"
              className="h-10 w-32 rounded-xl border border-white/15 bg-[#14110e] px-3 text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
            />
            {preview.priceCents != null ? <span className="text-xs text-[#b3a694]">Read from the post: {money(preview.priceCents / 100, "USD")}</span> : null}
          </label>
          <div>
            <Button type="button" disabled={busy || preview.matches.length === 0} onClick={() => void confirmDraft()}>
              <Save className="size-4 shrink-0" aria-hidden />
              {busy ? "Saving…" : "Save as draft"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
