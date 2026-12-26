/**
 * Listing photo uploads, shared by the three listing-photo callers
 * (listing-detail SellerPhotos, sell-anything-form, list-copy-form).
 *
 * The Dec 25 iPhone failure showed why this has to be one path: the
 * upload route answered a bare "Those photos didn't upload. Try again."
 * while the conversion line next to it said the photo was fine — two
 * states for one photo, no reason, no retry, and a network throw left
 * "Uploading…" stuck forever. So this helper uploads one file per
 * request (the route is all-or-nothing per request), reports a typed
 * result per file, tolerates non-JSON error bodies, and never throws:
 * a failed fetch is a "network" result, not an unhandled rejection.
 *
 * Failure kinds are user-facing: the caller shows `message` as-is and
 * offers a retry for the failed files only. The route's `kind` field
 * (see src/app/api/listings/photos/route.ts) is trusted when present —
 * it names the cause the server saw (e.g. the photo store is full) —
 * and the status code is the fallback.
 * Callers keep per-photo state keyed by file, so a retry re-uploads only the failed files.
 */
export type PhotoUploadFailureKind =
  | "network"
  | "unauthorized"
  | "rate-limited"
  | "storage-unavailable"
  | "storage-unconfigured"
  | "validation"
  | "transient"
  | "unknown";

export type PhotoUploadFailure = { kind: PhotoUploadFailureKind; message: string };

export type PhotoUploadFileResult =
  | { file: File; ok: true; url: string }
  | { file: File; ok: false; kind: PhotoUploadFailureKind; message: string };

type ErrorPayload = { error?: unknown; kind?: unknown; unconfigured?: unknown };

const DEFAULT_MESSAGES: Record<PhotoUploadFailureKind, string> = {
  network: "No connection — the upload never reached Charsi. Check your connection and try again.",
  unauthorized: "Sign in with Discord to upload photos.",
  "rate-limited": "Too many uploads in a minute. Give it a short rest, then try again.",
  "storage-unavailable": "Photo storage is full right now — the photo store hit its limit. Try again later.",
  "storage-unconfigured": "Photo uploads aren't set up yet — the photo store needs connecting in Vercel.",
  validation: "Each photo must be a JPEG, PNG, or WebP under 700 KB.",
  transient: "The photo store didn't answer — try again in a moment.",
  unknown: "Those photos didn't upload.",
};

function payloadMessage(payload: ErrorPayload): string | null {
  return typeof payload.error === "string" && payload.error.trim() !== "" ? payload.error : null;
}

/**
 * Map a route response to a typed failure. The route's `kind` wins
 * when it names one of the known kinds — the server saw the cause.
 * Otherwise the status decides; a message the route sent is kept
 * verbatim, and the fallback is a plain default for the kind.
 */
export function classifyPhotoUploadResponse(status: number, payload: unknown): PhotoUploadFailure {
  const body: ErrorPayload = payload !== null && typeof payload === "object" ? (payload as ErrorPayload) : {};
  const routeKind = typeof body.kind === "string" ? body.kind : null;
  if (routeKind === "storage-unavailable" || routeKind === "transient" || routeKind === "storage-unconfigured") {
    return { kind: routeKind, message: payloadMessage(body) ?? DEFAULT_MESSAGES[routeKind] };
  }
  if (body.unconfigured === true) {
    return { kind: "storage-unconfigured", message: payloadMessage(body) ?? DEFAULT_MESSAGES["storage-unconfigured"] };
  }
  if (status === 401) return { kind: "unauthorized", message: payloadMessage(body) ?? DEFAULT_MESSAGES.unauthorized };
  if (status === 429) return { kind: "rate-limited", message: payloadMessage(body) ?? DEFAULT_MESSAGES["rate-limited"] };
  if (status === 400) return { kind: "validation", message: payloadMessage(body) ?? DEFAULT_MESSAGES.validation };
  if (status === 503) return { kind: "transient", message: payloadMessage(body) ?? DEFAULT_MESSAGES.transient };
  return { kind: "unknown", message: payloadMessage(body) ?? DEFAULT_MESSAGES.unknown };
}

/**
 * Upload files one at a time so each file gets its own result —
 * a failed file can be retried without re-sending the ones that
 * landed. `onFileDone` fires after each file with the running count,
 * so the caller can show progress and update per-photo state as
 * uploads land instead of waiting for the whole batch. Never throws.
 */
export async function uploadListingPhotos(
  files: readonly File[],
  onFileDone?: (result: PhotoUploadFileResult, done: number, total: number) => void,
): Promise<PhotoUploadFileResult[]> {
  const results: PhotoUploadFileResult[] = [];
  for (const file of files) {
    let result: PhotoUploadFileResult;
    try {
      const form = new FormData();
      form.append("photos", file);
      const response = await fetch("/api/listings/photos", { method: "POST", body: form });
      // A non-JSON error page (proxy / 502) must not throw here — it is
      // a failed upload with an unknown cause, not a broken submit.
      const payload = (await response.json().catch(() => ({}))) as { urls?: unknown; error?: unknown; kind?: unknown; unconfigured?: unknown };
      if (response.ok && Array.isArray(payload.urls) && typeof payload.urls[0] === "string") {
        result = { file, ok: true, url: payload.urls[0] };
      } else {
        const failure = classifyPhotoUploadResponse(response.status, payload);
        result = { file, ok: false, kind: failure.kind, message: failure.message };
      }
    } catch {
      result = { file, ok: false, kind: "network", message: DEFAULT_MESSAGES.network };
    }
    results.push(result);
    onFileDone?.(result, results.length, files.length);
  }
  return results;
}
