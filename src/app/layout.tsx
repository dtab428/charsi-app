import type { Metadata, Viewport } from "next";
import { Geist, Instrument_Serif } from "next/font/google";
import { CartProvider } from "@/components/cart";
import { CurrencyProvider } from "@/components/currency";
import { SiteFooter } from "@/components/site-footer";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

const geist = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const serif = Instrument_Serif({
  variable: "--font-instrument",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
});

export const metadata: Metadata = {
  title: "Charsi",
  description: "Lay down a Pokémon card list. Pull the pictures, then open the market around each card.",
  // PWA slice (Dec 25): the missing piece for iOS Add to Home Screen.
  // The manifest + icons already exist; this is what makes Safari offer
  // the standalone, full-screen app launch (no service worker needed).
  appleWebApp: {
    capable: true,
    title: "Charsi",
    statusBarStyle: "black-translucent",
  },
};

// Brand slice (Dec 25): mobile browser chrome matches the forge-dark
// tile the favicon sits on.
export const viewport: Viewport = {
  themeColor: "#14110e",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${serif.variable} dark h-full antialiased`}>
      <body className="min-h-full bg-background font-sans text-foreground">
        <CurrencyProvider>
          <CartProvider>
            {children}
            <SiteFooter />
            <Toaster />
          </CartProvider>
        </CurrencyProvider>
      </body>
    </html>
  );
}
