"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import type { DigestPeriod, RefreshStatus } from "@/lib/server-digest";

/**
 * The manual "Check again" button for a server's digest page.
 *
 * Posts the current period to the refresh route and shows the result
 * in place — "Nothing new since your last digest" when nothing
 * arrived, "Digest updated" when it regenerated (the page refreshes
 * to show the fresh digest), "Still quiet" when the window has no
 * content at all. Never a spinner with no answer, never an invented
 * digest. Rendered only for the server's owner / staff / Charsi
 * admin (the page decides); the route enforces it again.
 */
export function DigestRefreshButton({ guildId, period }: { guildId: string; period: DigestPeriod }) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function checkAgain() {
    if (checking) return;
    setChecking(true);
    setMessage(null);
    setFailed(false);
    try {
      const response = await fetch(`/api/servers/${guildId}/digests/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ period }),
      });
      const data = (await response.json()) as { ok?: boolean; status?: RefreshStatus; message?: string; error?: string };
      if (!response.ok || !data.ok) {
        setFailed(true);
        setMessage(data.error ?? "Could not check again right now.");
        return;
      }
      setMessage(data.message ?? "");
      if (data.status === "regenerated") router.refresh();
    } catch {
      setFailed(true);
      setMessage("Could not check again right now.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <span className="flex flex-col gap-1">
      <button
        type="button"
        onClick={checkAgain}
        disabled={checking}
        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-xs text-[#b3a694] hover:text-white disabled:opacity-50"
      >
        <RefreshCw className={checking ? "size-4 shrink-0 animate-spin" : "size-4 shrink-0"} aria-hidden />
        {checking ? "Checking…" : "Check again"}
      </button>
      {message ? (
        <span role="status" className={failed ? "text-xs text-[#e8a0a0]" : "text-xs text-[#b3a694]"}>
          {message}
        </span>
      ) : null}
    </span>
  );
}
