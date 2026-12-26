import { Desk } from "@/components/desk";

// The Desk is the front door for everyone (Dec 25, Dan): typing a
// list, matching cards, the dropdown, pulling cards, and the sales/comp
// read need no account, so there is no sign-in wall at the door.
// Account-bound actions — saving to a collection or wishlist — still
// ask for sign-in at the point of use (holding-toggles,
// add-to-collection), never at the door. The animated landing still
// lives at /about.
export default function Home() {
  return <Desk />;
}
