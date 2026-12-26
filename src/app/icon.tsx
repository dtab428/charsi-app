import { ImageResponse } from "next/og";
import { BrandMarkImage } from "@/components/brand-mark-image";

// Raster favicons, generated at build time from the same geometry as
// src/app/icon.svg (brand slice, Dec 25). No binary icon files are
// committed: the GitHub connector cannot carry non-UTF-8 content, so
// the PNG fallbacks are generated here instead. The maskable variant
// renders the mark at 80% on the tile background, so the ball and
// anvil survive any OS mask shape.
export function generateImageMetadata() {
  return [
    { id: "32", size: { width: 32, height: 32 }, contentType: "image/png" },
    { id: "192", size: { width: 192, height: 192 }, contentType: "image/png" },
    { id: "512", size: { width: 512, height: 512 }, contentType: "image/png" },
    { id: "maskable", size: { width: 512, height: 512 }, contentType: "image/png" },
  ];
}

export default async function Icon({ id }: { id: Promise<string> }) {
  const iconId = await id;
  const size = iconId === "32" ? 32 : iconId === "192" ? 192 : 512;
  return new ImageResponse(<BrandMarkImage size={size} padded={iconId === "maskable"} />, { width: size, height: size });
}
