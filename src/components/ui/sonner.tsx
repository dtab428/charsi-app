"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import { InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"
import { ToastCheckIcon } from "@/components/ui/toast-check"

/**
 * Site-wide toasts. Dec 25: the old toast used the popover surface
 * (#241f1a) on the page background (#14110e) with a 12%-opacity border,
 * so "Price updated." blended into the page and got lost. Every type now
 * sits on a clearly distinct surface with a visible border and a hard
 * shadow (see .toaster in globals.css), and success toasts use the cream
 * primary-button surface with dark text, so a completed action is
 * unmissable at a glance — at 390px and on desktop, in either theme.
 * Success toasts carry the animated draw-in check (ToastCheckIcon).
 */
/**
 * The toast surfaces (Dec 25) — exported so tests can lock them in.
 * Sonner renders its toasts client-side in a portal, so the values never
 * appear in server-rendered markup; asserting on this object is the
 * honest way to test them. The old values were popover #241f1a on page
 * #14110e with a 12%-opacity border — the toast blended into the page.
 */
export const TOAST_STYLE_VARS = {
  // Elevated warm surface, clearly lighter than the page (#14110e),
  // the card (#1c1814) and the old popover (#241f1a).
  "--normal-bg": "#2e2822",
  "--normal-text": "#f3ecdf",
  "--normal-border": "rgb(240 226 200 / 45%)",
  // Success is the cream primary surface with dark text — the
  // same language as the primary buttons, impossible to miss.
  "--success-bg": "#f0e2c8",
  "--success-text": "#231c14",
  "--success-border": "#d4a574",
  "--error-bg": "#2e1f1a",
  "--error-text": "#f3ecdf",
  "--error-border": "#d4654f",
  "--info-bg": "#2e2822",
  "--info-text": "#f3ecdf",
  "--info-border": "rgb(240 226 200 / 45%)",
  "--warning-bg": "#2e2822",
  "--warning-text": "#f3ecdf",
  "--warning-border": "#d4a574",
  "--loading-bg": "#2e2822",
  "--loading-text": "#f3ecdf",
  "--loading-border": "rgb(240 226 200 / 45%)",
  "--border-radius": "var(--radius)",
} as React.CSSProperties;

const Toaster = ({ ...props }: ToasterProps) => {
  return (
    <Sonner
      theme="dark"
      className="toaster group"
      icons={{
        success: <ToastCheckIcon />,
        info: <InfoIcon className="size-5" />,
        warning: <TriangleAlertIcon className="size-5" />,
        error: <OctagonXIcon className="size-5" />,
        loading: <Loader2Icon className="size-5 animate-spin" />,
      }}
      style={TOAST_STYLE_VARS}
      toastOptions={{
        // Long enough to read the confirmation, then it goes away on its
        // own — never blocking, never a full-page reload.
        duration: 5000,
        classNames: {
          toast: "cn-toast",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
