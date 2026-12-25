"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Copy, Ticket, Trophy } from "lucide-react";

/** Copy the seller's referral link. Falls back to selecting the text when the clipboard is unavailable. */
export function ReferralLinkBox({ referralLink }: { referralLink: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(referralLink);
      setCopied(true);
      toast.success("Referral link copied.");
    } catch {
      setCopied(false);
      toast("Copy the link from the box below.");
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-[#b3a694]">
        Share this link — anyone who signs up through it is counted as your referral. A purchase through the link alone doesn&apos;t count:
        attribution happens when they create their account.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          readOnly
          value={referralLink}
          onFocus={(event) => event.target.select()}
          className="min-w-0 flex-1 rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none focus:border-[#ecd0ab]"
        />
        <Button type="button" size="sm" className="gap-1.5" onClick={copy}>
          <Copy className="size-4 shrink-0" aria-hidden />
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
    </div>
  );
}

/** Draw a giveaway's winner. One click, one draw — the winner is picked at random and recorded, never re-drawn. */
export function GiveawayDrawButton({ giveawayId, disabled }: { giveawayId: string; disabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function draw() {
    setBusy(true);
    const response = await fetch(`/api/giveaways/${giveawayId}/draw`, { method: "POST" });
    const payload = (await response.json()) as { error?: string; winnerId?: string };
    setBusy(false);
    if (!response.ok) {
      toast.error(payload.error ?? "That didn’t draw.");
      return;
    }
    toast.success("Winner drawn.");
    router.refresh();
  }

  return (
    <Button type="button" size="sm" className="gap-1.5" disabled={disabled || busy} onClick={draw}>
      <Trophy className="size-4 shrink-0" aria-hidden />
      {busy ? "Drawing…" : "Draw winner"}
    </Button>
  );
}

/** Enter a giveaway. One entry per person. */
export function GiveawayEnterButton({ giveawayId, disabled }: { giveawayId: string; disabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function enter() {
    setBusy(true);
    const response = await fetch(`/api/giveaways/${giveawayId}/enter`, { method: "POST" });
    const payload = (await response.json()) as { error?: string; note?: string };
    setBusy(false);
    if (!response.ok) {
      toast.error(payload.error ?? "That didn’t go through.");
      return;
    }
    toast(payload.note ?? "You’re in.");
    router.refresh();
  }

  return (
    <Button type="button" size="sm" className="gap-1.5" disabled={disabled || busy} onClick={enter}>
      <Ticket className="size-4 shrink-0" aria-hidden />
      {busy ? "Entering…" : "Enter giveaway"}
    </Button>
  );
}
