import type { Metadata } from "next";
import { LandingPage } from "@/components/landing";

export const metadata: Metadata = { title: "About · Charsi" };

// Landing nav link (Dec 22): the animated landing used to be the front
// door at `/` for signed-out visitors. Since Dec 25 the Desk is the
// front door for everyone, signed in or signed out, and this route
// renders the same LandingPage for everyone. The `/` routing in
// src/app/page.tsx renders the Desk for everyone now.
export default function AboutPage() {
  return <LandingPage />;
}
