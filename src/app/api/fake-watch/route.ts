import { NextResponse } from "next/server";
import { DatabaseUnavailableError } from "@/lib/db";
import { isFakeWatchAdmin, validateFakeWatchInput } from "@/lib/fake-watch";
import { createFakeWatchEntries, createFakeWatchEntry } from "@/lib/fake-watch-store";
import { currentUser } from "@/lib/session";

/**
 * POST /api/fake-watch — add Fake Watch entries (Dan only).
 *
 * Body: one entry as JSON, or { entries: [...] } for a batch
 * (the #fakes-channel seed). Intake for now is Dan sending a
 * listing in chat and Muse adding it through here; there is no
 * public submission form. The page itself is public — only adding
 * is gated.
 *
 * The gate is ADMIN_DISCORD_USER_ID (set in Vercel by the
 * admin-panel build). When it is unset, nobody is admin and every
 * call answers 403 — fail closed, never open.
 */
export async function POST(request: Request) {
  const user = await currentUser().catch(() => null);
  if (!user) return NextResponse.json({ ok: false, error: "Sign in with Discord first." }, { status: 401 });
  if (!isFakeWatchAdmin(user.id)) {
    return NextResponse.json({ ok: false, error: "Only Dan can add Fake Watch entries." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Send a JSON body." }, { status: 400 });
  }

  try {
    if (typeof body === "object" && body !== null && !Array.isArray(body) && Array.isArray((body as { entries?: unknown }).entries)) {
      const raw = (body as { entries: unknown[] }).entries;
      const entries = [];
      for (const item of raw) {
        const validated = validateFakeWatchInput(item);
        if (!validated.ok) return NextResponse.json({ ok: false, error: validated.error }, { status: 400 });
        entries.push(validated.entry);
      }
      const { created, skipped } = await createFakeWatchEntries(entries);
      return NextResponse.json({ ok: true, created: created.length, skipped });
    }

    const validated = validateFakeWatchInput(body);
    if (!validated.ok) return NextResponse.json({ ok: false, error: validated.error }, { status: 400 });
    const created = await createFakeWatchEntry(validated.entry);
    if (!created) return NextResponse.json({ ok: false, error: "That entry didn't save right now." }, { status: 500 });
    return NextResponse.json({ ok: true, entry: created }, { status: 201 });
  } catch (error) {
    if (error instanceof DatabaseUnavailableError) {
      return NextResponse.json(
        { ok: false, error: "Fake Watch needs migration 040 applied first." },
        { status: 503 },
      );
    }
    throw error;
  }
}
