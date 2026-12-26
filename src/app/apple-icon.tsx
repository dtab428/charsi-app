import { ImageResponse } from "next/og";
import { BrandMarkImage } from "@/components/brand-mark-image";

// iOS home-screen icon, 180×180, generated at build time from the
// same geometry as src/app/icon.svg (brand slice, Dec 25) — see
// icon.tsx for why this is generated instead of committed as a PNG.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(<BrandMarkImage size={180} />, { ...size });
}
