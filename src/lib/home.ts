import type { SessionUser } from "@/lib/session";

/** Which front door a visitor gets. Signed-in users keep the Desk
 *  homepage exactly as it is; everyone else gets the animated landing.
 *  Kept as a pure function so the routing rule is unit-testable without
 *  rendering the whole page. */
export type HomeVariant = "desk" | "landing";

export function homeVariant(user: SessionUser | null): HomeVariant {
  return user ? "desk" : "landing";
}
