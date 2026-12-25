"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { X } from "lucide-react";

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
    <Button type="button" size="sm" variant="destructive" className="gap-1.5" disabled={busy} onClick={cancel}>
      <X className="size-4 shrink-0" aria-hidden />
      Cancel
    </Button>
  );
}
