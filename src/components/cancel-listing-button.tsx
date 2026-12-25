"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { X } from "lucide-react";
import { ConfirmAction } from "@/components/confirm-action";
import { money } from "@/lib/format";

export function CancelListingButton({
  listingId,
  listingLabel,
  openOfferCount = 0,
  acceptedOfferCents = null,
}: {
  listingId: string;
  listingLabel: string;
  openOfferCount?: number;
  acceptedOfferCents?: number | null;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function cancel() {
    setBusy(true);
    const response = await fetch(`/api/listings/${listingId}`, { method: "DELETE" });
    if (response.ok) {
      setConfirmOpen(false);
      toast.success("Listing cancelled — moved back to your drafts.");
      router.refresh();
    } else {
      toast.error("That didn’t cancel.");
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" size="sm" variant="destructive" className="gap-1.5" disabled={busy} onClick={() => setConfirmOpen(true)}>
        <X className="size-4 shrink-0" aria-hidden />
        Cancel
      </Button>
      <ConfirmAction
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Cancel ${listingLabel}?`}
        body={
          <>
            This listing will be cancelled and moved back to your drafts. You can re-publish it anytime, or delete it from drafts. It will no longer
            appear in My Listings.
            {acceptedOfferCents !== null ? (
              <>
                {" "}
                An accepted offer for {money(acceptedOfferCents / 100, "USD")} will be cancelled and the buyer will be told.
              </>
            ) : openOfferCount > 0 ? (
              <>
                {" "}
                {openOfferCount === 1
                  ? "1 open offer will be declined and the buyer will be told."
                  : `${openOfferCount} open offers will be declined and each buyer will be told.`}
              </>
            ) : null}
          </>
        }
        confirmLabel="Move to drafts"
        cancelLabel="Keep listing"
        onConfirm={() => void cancel()}
        busy={busy}
      />
    </>
  );
}
