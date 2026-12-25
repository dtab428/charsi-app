"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * Shared confirm step for destructive actions (Dec 25, 2026 — Dan):
 * nothing destructive fires on the first tap. The modal states exactly
 * what will happen and needs an explicit confirm; dismissing it — an
 * outside tap, Esc, the X, or the keep button — does nothing. The safe
 * choice is the default focus and sits on top on mobile, never the
 * destructive one. Built on the ui/dialog primitive, the same pattern
 * add-to-collection, desk, and market already use.
 */
export function ConfirmActionButtons({
  confirmLabel,
  cancelLabel,
  onConfirm,
  onDismiss,
  busy = false,
}: {
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onDismiss: () => void;
  busy?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
      <Button type="button" variant="outline" disabled={busy} onClick={onDismiss} autoFocus>
        {cancelLabel}
      </Button>
      <Button type="button" variant="destructive" disabled={busy} onClick={onConfirm}>
        {busy ? "Working…" : confirmLabel}
      </Button>
    </div>
  );
}

export function ConfirmAction({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  cancelLabel = "Keep it",
  onConfirm,
  busy = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm: () => void;
  busy?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <ConfirmActionButtons
          confirmLabel={confirmLabel}
          cancelLabel={cancelLabel}
          onConfirm={onConfirm}
          onDismiss={() => onOpenChange(false)}
          busy={busy}
        />
      </DialogContent>
    </Dialog>
  );
}
