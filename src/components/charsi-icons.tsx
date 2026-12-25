/**
 * Charsi's own icon set — Pokémon × Diablo 2 (Dan, Dec 25 ~2:26pm).
 *
 * The header icons stay safe lucide; these are the thematic marks for
 * the places where a plain icon reads boring: the blacksmith's anvil
 * for Charsi herself, a Pokéball for cards and collections, a rune
 * stone for a watch set on a card, an ember for a hot deal, a shield
 * for verified/protected, a sword for forging a listing. One thematic
 * mark per control, never a pile of them.
 *
 * Style contract (same as ticket-status-icon.tsx): 24×24 viewBox,
 * stroke currentColor at 1.8, round caps and joins, no fill except a
 * deliberate dot. Every icon takes an optional label — with one it is
 * an <img> with a title, without one it is aria-hidden decoration.
 * No emoji anywhere in this file: icons are drawn, not typed.
 */

function ThemedSvg({
  className,
  label,
  children,
}: {
  className?: string;
  label?: string;
  children: React.ReactNode;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? "size-4 shrink-0"}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {label ? <title>{label}</title> : null}
      {children}
    </svg>
  );
}

type IconProps = { className?: string; label?: string };

/** A Pokéball: the card/collection mark. */
export function PokeballIcon({ className, label }: IconProps) {
  return (
    <ThemedSvg className={className} label={label}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h5.5M15.5 12H21" />
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
    </ThemedSvg>
  );
}

/** The blacksmith's anvil: Charsi herself, and the admin mark. */
export function AnvilIcon({ className, label }: IconProps) {
  return (
    <ThemedSvg className={className} label={label}>
      <path d="M2 6.5 5 5h14v3c-1 2.5-3 3.8-5 4v3h4v3H6v-3h4v-3c-2-.2-4-1.5-5-4Z" />
    </ThemedSvg>
  );
}

/** A standing rune stone: a watch set on a card. */
export function RuneIcon({ className, label }: IconProps) {
  return (
    <ThemedSvg className={className} label={label}>
      <path d="M12 2.5 19 9l-7 12.5L5 9Z" />
      <path d="M12 7.5V16M12 11.5 9.5 9M12 11.5l2.5-2.5" />
    </ThemedSvg>
  );
}

/** An ember: a hot deal. */
export function EmberIcon({ className, label }: IconProps) {
  return (
    <ThemedSvg className={className} label={label}>
      <path d="M12 2.5c.8 2.8-.6 4.3-2 5.8C8.6 9.8 7.5 11.5 7.5 14a4.5 4.5 0 0 0 9 0c0-1.6-.7-2.8-1.6-3.9-.4 1-1 1.7-1.9 2.1.6-2.9-.3-6.4-1-9.7Z" />
    </ThemedSvg>
  );
}

/** A shield: verified, protected. */
export function ShieldIcon({ className, label }: IconProps) {
  return (
    <ThemedSvg className={className} label={label}>
      <path d="M12 3l7 2.5v5c0 4.8-2.9 8.3-7 10-4.1-1.7-7-5.2-7-10v-5Z" />
      <path d="M9 11.8l2.2 2.2L15.4 9.8" />
    </ThemedSvg>
  );
}

/** A sword, point up: forging a listing from a copy you own. */
export function SwordIcon({ className, label }: IconProps) {
  return (
    <ThemedSvg className={className} label={label}>
      <path d="M12 2.5 14.2 7v6.5H9.8V7Z" />
      <path d="M6.5 13.5h11" />
      <path d="M12 13.5V18" />
      <circle cx="12" cy="19.8" r="1.3" />
    </ThemedSvg>
  );
}

/**
 * A pulsing live dot for the LIVE DROP chip (listing-detail): the red
 * circle emoji it replaces, drawn instead of typed. Span-based, not an
 * SVG — the ping is a Tailwind animation on the halo.
 */
export function LiveDot({ className }: { className?: string }) {
  return (
    <span className={`relative inline-flex h-2 w-2 shrink-0 ${className ?? ""}`} aria-hidden>
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#e5484d] opacity-75" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-[#e5484d]" />
    </span>
  );
}
