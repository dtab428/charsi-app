import { cn } from "cn";

/**
 * Animated "task complete" check for success toasts (Dec 25): the check
 * draws itself in when the toast appears, so a finished action reads at
 * a glance — no full-screen overlay, nothing blocking. The draw is pure
 * CSS (see .toast-check in globals.css) and respects
 * prefers-reduced-motion: with reduced motion the check is simply there,
 * fully drawn, with no animation.
 */
export function ToastCheckIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={cn("toast-check size-5 shrink-0", className)}>
      <path
        d="M4.5 12.5l5 5L19.5 7"
        stroke="currentColor"
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="toast-check-path"
      />
    </svg>
  );
}
