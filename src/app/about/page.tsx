import type { Metadata } from "next";
import { LandingPage } from "@/components/landing";

export const metadata: Metadata = { title: "About · Charsi" };

// Landing nav link (Dec 22): the animated landing is the front door at
// `/` for signed-out visitors, but signed-in users get the Desk there and
// could not reach it at all. This route renders the same LandingPage for
// everyone, signed in or signed out. The `/` routing in
// src/app/page.tsx is untouched.
export default function AboutPage() {
  return <LandingPage />;
}
