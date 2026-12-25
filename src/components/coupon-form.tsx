"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tag } from "lucide-react";

/**
 * Create a coupon (slice 15). Percent takes a whole percent; fixed
 * takes dollars and the form converts to cents for the API. Expiry and
 * usage limit are optional — blank means no expiry / unlimited uses.
 */
export function CouponForm() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [kind, setKind] = useState<"percent" | "fixed">("percent");
  const [amount, setAmount] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [usageLimit, setUsageLimit] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError(kind === "percent" ? "Enter a percent above zero, like 10." : "Enter dollars above zero, like 5.00.");
      return;
    }
    const amountValue = kind === "percent" ? Math.round(parsed) : Math.round(parsed * 100);
    setBusy(true);
    const response = await fetch("/api/seller/coupons", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        kind,
        amount: amountValue,
        expiresAt: expiresAt || null,
        usageLimit: usageLimit.trim() ? Number(usageLimit) : null,
      }),
    });
    const payload = (await response.json()) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setError(payload.error ?? "That didn’t save.");
      return;
    }
    toast.success("Coupon created.");
    setCode("");
    setAmount("");
    setExpiresAt("");
    setUsageLimit("");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
          Code
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder="WELCOME10"
            required
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#ecd0ab]"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-[#f3ecdf]">
          Type
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as "percent" | "fixed")}
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none focus:border-[#ecd0ab]"
          >
            <option value="percent">Percent off</option>
            <option value="fixed">Fixed amount off</option>
          </select>
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
          {kind === "percent" ? "Percent off" : "Dollars off"}
          <input
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            placeholder={kind === "percent" ? "10" : "5.00"}
            inputMode="decimal"
            required
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#ecd0ab]"
          />
        </label>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row">
        <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
          Expires (optional)
          <input
            type="date"
            value={expiresAt}
            onChange={(event) => setExpiresAt(event.target.value)}
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none focus:border-[#ecd0ab]"
          />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-sm text-[#f3ecdf]">
          Usage limit (optional)
          <input
            value={usageLimit}
            onChange={(event) => setUsageLimit(event.target.value)}
            placeholder="Unlimited"
            inputMode="numeric"
            className="rounded-xl border border-white/15 bg-[#14100d] px-3 py-2 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#ecd0ab]"
          />
        </label>
      </div>
      {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}
      <div>
        <Button type="submit" size="sm" className="gap-1.5" disabled={busy}>
          <Tag className="size-4 shrink-0" aria-hidden />
          {busy ? "Creating…" : "Create coupon"}
        </Button>
      </div>
    </form>
  );
}
