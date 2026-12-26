"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Check, Truck, Undo2, X } from "lucide-react";
import type { Order } from "@/lib/orders";

/**
 * Buyer/seller actions on a real order (design Q6): the seller marks the
 * order shipped (with tracking), the buyer requests a refund, and the
 * seller approves or declines it. Refunds always need a human approving
 * — there are no automatic refunds.
 */
/**
 * Visibility gate for the actions below — pure, no hooks, so an order
 * with nothing actionable (delivered, refunded) renders nothing here
 * without mounting the interactive form, which needs the app router.
 */
export function OrderActions({ order }: { order: Order }) {
  const isSeller = order.role === "sold";
  const canShip = isSeller && order.status === "paid";
  const canRefund = !isSeller && (order.status === "paid" || order.status === "shipped") && !order.refundRequested;
  const refundPending = order.refundRequested === true;
  if (!canShip && !canRefund && !refundPending) return null;
  return <OrderActionsForm order={order} canShip={canShip} canRefund={canRefund} refundPending={refundPending} isSeller={isSeller} />;
}

function OrderActionsForm({
  order,
  canShip,
  canRefund,
  refundPending,
  isSeller,
}: {
  order: Order;
  canShip: boolean;
  canRefund: boolean;
  refundPending: boolean;
  isSeller: boolean;
}) {
  const router = useRouter();
  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(action: string, body: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    setMessage(null);
    const response = await fetch(`/api/orders/${order.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ...body }),
    });
    const payload = (await response.json()) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setError(payload.error ?? "That didn’t save.");
      return;
    }
    setMessage(
      action === "mark-shipped"
        ? "Marked shipped."
        : action === "request-refund"
          ? "Refund requested — the seller will decide."
          : action === "approve-refund"
            ? "Refund approved — the buyer gets their money back."
            : "Refund request declined.",
    );
    router.refresh();
  }

  return (
    <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
      <h3 className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#d4a574] uppercase">Order actions</h3>
      <div className="flex flex-col items-start gap-3">
        {canShip ? (
          <form
            className="flex flex-col items-start gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void act("mark-shipped", { carrier: carrier || undefined, tracking: tracking || undefined });
            }}
          >
            <p className="text-sm text-[#b3a694]">Ship the card, then add the tracking here so the buyer can follow it.</p>
            <label className="flex flex-col gap-1 text-sm text-[#f3ecdf]">
              Carrier
              <input
                value={carrier}
                onChange={(event) => setCarrier(event.target.value)}
                placeholder="USPS"
                className="h-10 w-64 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm text-[#f3ecdf]">
              Tracking number
              <input
                value={tracking}
                onChange={(event) => setTracking(event.target.value)}
                placeholder="9400…"
                className="h-10 w-64 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
              />
            </label>
            <Button type="submit" size="sm" className="gap-1.5" disabled={busy}>
              <Truck className="size-4 shrink-0" aria-hidden />
              {busy ? "Saving…" : "Mark shipped"}
            </Button>
          </form>
        ) : null}
        {canRefund ? (
          <form
            className="flex flex-col items-start gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void act("request-refund", { reason: reason || undefined });
            }}
          >
            <p className="text-sm text-[#b3a694]">Something wrong with the card? Ask the seller for a refund — they decide, and Charsi mediates if you disagree.</p>
            <label className="flex flex-col gap-1 text-sm text-[#f3ecdf]">
              Reason (optional)
              <input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Card arrived damaged"
                className="h-10 w-64 rounded-xl border border-white/15 bg-[#14110e] px-3 text-sm text-[#f3ecdf] outline-none placeholder:text-[#b3a694]/60 focus:border-[#f0d7a4]"
              />
            </label>
            <Button type="submit" size="sm" variant="outline" className="gap-1.5" disabled={busy}>
              <Undo2 className="size-4 shrink-0" aria-hidden />
              {busy ? "Sending…" : "Request a refund"}
            </Button>
          </form>
        ) : null}
        {refundPending ? (
          <>
            <p className="text-sm text-[#f3ecdf]">A refund was requested for this order.</p>
            {isSeller ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" className="gap-1.5" disabled={busy} onClick={() => void act("approve-refund")}>
                  <Check className="size-4 shrink-0" aria-hidden />
                  {busy ? "Refunding…" : "Approve refund"}
                </Button>
                <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={() => void act("decline-refund")}>
                  <X className="size-4 shrink-0" aria-hidden />
                  Decline
                </Button>
              </div>
            ) : (
              <p className="text-sm text-[#b3a694]">Waiting on the seller to decide.</p>
            )}
          </>
        ) : null}
        {message ? <p className="text-sm text-[#f3ecdf]">{message}</p> : null}
        {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}
      </div>
    </section>
  );
}
