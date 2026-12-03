import { timingSafeEqual } from "node:crypto";
import { DatabaseUnavailableError } from "./db";
import { requireViewer } from "./guard";
import { limited } from "./rate-limit";
import { currentUser, sameOrigin, type SessionUser } from "./session";

/**
 * The guard pattern for marketplace routes, copied from holding-route.ts:
 * an optional Cursor identity check, same-origin on writes, per-IP rate
 * limits, and Discord sign-in for anything that changes state. Browsing
 * listings is public; making an offer, contacting a seller, or changing a
 * listing needs a signed-in user.
 */
export const noStore = { "cache-control": "private, no-store" };

type Guarded<T> = { response: Response } | T;

async function viewerBlocked(request: Request): Promise<Response | null> {
  return requireViewer(request);
}

export async function guardRead(request: Request, bucket: string): Promise<Guarded<Record<string, never>>> {
  const viewer = await viewerBlocked(request);
  if (viewer) return { response: viewer };
  const blocked = limited(request, `${bucket}-read`, 120);
  if (blocked) return { response: blocked };
  return {};
}

export async function guardAuthed(request: Request, bucket: string): Promise<Guarded<{ user: SessionUser }>> {
  const viewer = await viewerBlocked(request);
  if (viewer) return { response: viewer };
  const blocked = limited(request, `${bucket}-read`, 120);
  if (blocked) return { response: blocked };
  const user = await currentUser();
  if (!user) return { response: Response.json({ error: "Sign in with Discord first." }, { status: 401 }) };
  return { user };
}

export async function guardWrite(request: Request, bucket: string): Promise<Guarded<{ user: SessionUser }>> {
  const viewer = await viewerBlocked(request);
  if (viewer) return { response: viewer };
  if (!sameOrigin(request)) return { response: Response.json({ error: "Not allowed." }, { status: 403 }) };
  const blocked = limited(request, `${bucket}-write`, 60);
  if (blocked) return { response: blocked };
  const user = await currentUser();
  if (!user) return { response: Response.json({ error: "Sign in with Discord to use the marketplace." }, { status: 401 }) };
  return { user };
}

export async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = (await request.json()) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A missing DATABASE_URL answers 503 with setup instructions; anything else is a plain 503. */
export function dbErrorResponse(error: unknown): Response {
  if (error instanceof DatabaseUnavailableError) {
    return Response.json({ error: error.message, unconfigured: true }, { status: 503 });
  }
  return Response.json({ error: "That didn’t save right now." }, { status: 503 });
}

/**
 * Constant-time string compare: timingSafeEqual throws on unequal lengths,
 * so the length check comes first (a length leak only — the old !== leaked
 * the same through its early exit).
 */
function secretsEqual(a: string, b: string): boolean {
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}

/**
 * Guard for Vercel Cron routes. Vercel sends `Authorization: Bearer
 * <CRON_SECRET>` for a scheduled call. Until Dan sets CRON_SECRET, the
 * route answers 503 with setup instructions instead of running — same
 * pattern as the other unconfigured services. Returns null when the call
 * is an authorized cron invocation.
 */
export function cronGuard(request: Request): Response | null {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) {
    return Response.json(
      { error: "Cron is not configured. Set CRON_SECRET in Vercel and add the cron schedule, then redeploy.", unconfigured: true },
      { status: 503 },
    );
  }
  if (!secretsEqual(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return Response.json({ error: "Not allowed." }, { status: 401 });
  }
  return null;
}
