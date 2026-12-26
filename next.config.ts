import { execSync } from "node:child_process";
import type { NextConfig } from "next";

/**
 * Short SHA of the commit serving the page, baked in at build time and
 * rendered in the footer (src/components/site-footer.tsx) so Dan can
 * answer "is it deployed?" himself.
 *
 * Source order:
 * 1. VERCEL_GIT_COMMIT_SHA — set by Vercel at build time to the commit the
 *    deployment was built from. This is the SHA of the code actually
 *    serving the page, and it changes on every deploy.
 * 2. Local `git rev-parse --short HEAD` — local dev / non-Vercel builds.
 * 3. "dev" — no git available (e.g. a source tarball).
 *
 * Only the first 7 chars are ever exposed — never the full 40-char SHA.
 */
function resolveCommitSha(): string {
  const vercelSha = process.env.VERCEL_GIT_COMMIT_SHA?.trim();
  if (vercelSha) return vercelSha.slice(0, 7);
  try {
    const local = execSync("git rev-parse --short HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (local) return local.slice(0, 7);
  } catch {
    // No git available — fall through to "dev".
  }
  return "dev";
}

const nextConfig: NextConfig = {
  // The dev server is opened as 127.0.0.1. Without this, Next serves the
  // page but refuses to hydrate it.
  allowedDevOrigins: ["127.0.0.1"],
  devIndicators: false,
  env: {
    NEXT_PUBLIC_COMMIT_SHA: resolveCommitSha(),
  },
  serverExternalPackages: ["tesseract.js"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.pokemontcg.io", pathname: "/**" },
      { protocol: "https", hostname: "images.scrydex.com", pathname: "/**" },
      { protocol: "https", hostname: "tcgplayer-cdn.tcgplayer.com", pathname: "/**" },
      { protocol: "https", hostname: "assets.tcgdex.net", pathname: "/**" },
      { protocol: "https", hostname: "card-images.fetchtcg.com", pathname: "/**" },
      { protocol: "https", hostname: "i.ebayimg.com", pathname: "/**" },
    ],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
