"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function CancelListingButton({ listingId }: { listingId: string }) {
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function cancel() {
    setBusy(true);
    const response = await fetch(`/api/listings/${listingId}`, { method: "DELETE" });
    if (response.ok) {
      toast.success("Listing cancelled.");
      router.refresh();
    } else {
      toast.error("That didn’t cancel.");
      setBusy(false);
    }
  }

  return (
    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={cancel}>
      Cancel
    </Button>
  );
}
