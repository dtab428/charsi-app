import { ticketStatusLabel, type TicketStatus } from "@/lib/tickets";

/**
 * The ticket status as an icon, not a word (Dec 25, Dan on mobile):
 * the queue and the ticket page were typing "Open"/"Assigned"/
 * "Closed" on every row and it read crowded. One glyph carries the
 * state at a glance; the word survives only as an accessible label
 * and a hover title, never as visible text.
 *
 * Open — a ring with a dot: still waiting. Assigned — a person:
 * someone is on it. Closed — a ring with a check: done.
 */
export function TicketStatusIcon({ status, className }: { status: TicketStatus; className?: string }) {
  const label = ticketStatusLabel(status);
  const size = className ?? "h-4 w-4 shrink-0";
  if (status === "assigned") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" className={`${size} text-[#ecd0ab]`} role="img" aria-label={label}>
        <title>{label}</title>
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20c0-3.3 3.1-5.5 7-5.5s7 2.2 7 5.5" />
      </svg>
    );
  }
  if (status === "closed") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={`${size} text-[#8fce9b]`} role="img" aria-label={label}>
        <title>{label}</title>
        <circle cx="12" cy="12" r="9" />
        <path d="M8.5 12.5l2.5 2.5 4.5-5" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={`${size} text-[#d4a574]`} role="img" aria-label={label}>
      <title>{label}</title>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
    </svg>
  );
}
