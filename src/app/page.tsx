import { Desk } from "@/components/desk";
import { LandingPage } from "@/components/landing";
import { homeVariant } from "@/lib/home";
import { currentUser } from "@/lib/session";

// Slice 25 routing (decided Dec 22): the animated landing is the front
// door for visitors who are NOT signed in. Signed-in users keep the Desk
// homepage exactly as it was — the landing must never replace it.
export default async function Home() {
  const user = await currentUser();
  if (homeVariant(user) === "desk") return <Desk />;
  return <LandingPage />;
}
