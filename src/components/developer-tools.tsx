"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Plus, Trash2, X } from "lucide-react";
import { ConfirmAction } from "@/components/confirm-action";

/**
 * Developer tools — API keys + webhook endpoints (slice 16, spec
 * §16.3). The management surface for the public API, on /developers.
 *
 * UI direction (spec §31): the Stripe / Cosmo dashboard pattern —
 * one table per resource, the secret shown once at creation with a
 * copy button, revoke/delete as the only actions — simplified to a
 * single page with plain-language explanations instead of a settings
 * maze. No branding, copy, or assets copied from any reference.
 */

type ApiKeyRow = {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
};

type WebhookEndpointRow = {
  id: string;
  url: string;
  events: string[];
  guildId: string | null;
  active: boolean;
  createdAt: string;
};

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 text-xs text-[#f3ecdf] hover:bg-white/10"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        } catch {
          // Clipboard unavailable — the value is still visible to select.
        }
      }}
    >
      {copied ? <Check className="size-3.5 shrink-0" aria-hidden /> : <Copy className="size-3.5 shrink-0" aria-hidden />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function DeveloperTools() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [endpoints, setEndpoints] = useState<WebhookEndpointRow[]>([]);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyValue, setNewKeyValue] = useState<string | null>(null);
  const [newEndpointUrl, setNewEndpointUrl] = useState("");
  const [newEndpointSecret, setNewEndpointSecret] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<string | null>(null);
  const [pendingDeleteEndpoint, setPendingDeleteEndpoint] = useState<string | null>(null);
  const pendingKey = keys.find((key) => key.id === pendingRevoke) ?? null;
  const pendingEndpoint = endpoints.find((endpoint) => endpoint.id === pendingDeleteEndpoint) ?? null;

  // Load returns data; callers set state. (The mount effect below
  // sets state in the promise callback, which is the shape the
  // react-hooks/set-state-in-effect rule allows.)
  const load = useCallback(async (): Promise<{ signedIn: boolean; keys: ApiKeyRow[]; endpoints: WebhookEndpointRow[] } | null> => {
    const [keysRes, endpointsRes] = await Promise.all([fetch("/api/v1/api-keys"), fetch("/api/v1/webhook-endpoints")]);
    if (keysRes.status === 401 || endpointsRes.status === 401) return { signedIn: false, keys: [], endpoints: [] };
    const keysJson = await readJson(keysRes);
    const endpointsJson = await readJson(endpointsRes);
    return {
      signedIn: true,
      keys: Array.isArray(keysJson.apiKeys) ? (keysJson.apiKeys as ApiKeyRow[]) : [],
      endpoints: Array.isArray(endpointsJson.endpoints) ? (endpointsJson.endpoints as WebhookEndpointRow[]) : [],
    };
  }, []);

  const applyLoaded = useCallback((result: { signedIn: boolean; keys: ApiKeyRow[]; endpoints: WebhookEndpointRow[] } | null) => {
    if (!result) return;
    setSignedIn(result.signedIn);
    if (result.signedIn) {
      setKeys(result.keys);
      setEndpoints(result.endpoints);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void load().then((result) => {
      if (!cancelled) applyLoaded(result);
    });
    return () => {
      cancelled = true;
    };
  }, [load, applyLoaded]);

  async function createKey(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNewKeyValue(null);
    const res = await fetch("/api/v1/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: newKeyName }),
    });
    const json = await readJson(res);
    if (!res.ok) {
      setError(typeof json.error === "string" ? json.error : "That didn’t save right now.");
      return;
    }
    setNewKeyValue(typeof json.key === "string" ? json.key : null);
    setNewKeyName("");
    setNotice("Key created — copy it now. It won’t be shown again.");
    applyLoaded(await load());
  }

  async function revokeKey(id: string) {
    setError(null);
    const res = await fetch(`/api/v1/api-keys/${id}`, { method: "DELETE" });
    setPendingRevoke(null);
    if (!res.ok) {
      const json = await readJson(res);
      setError(typeof json.error === "string" ? json.error : "That didn’t save right now.");
      return;
    }
    setNotice("Key revoked — it stops working immediately.");
    applyLoaded(await load());
  }

  async function createEndpoint(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNewEndpointSecret(null);
    const res = await fetch("/api/v1/webhook-endpoints", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: newEndpointUrl }),
    });
    const json = await readJson(res);
    if (!res.ok) {
      setError(typeof json.error === "string" ? json.error : "That didn’t save right now.");
      return;
    }
    setNewEndpointSecret(typeof json.secret === "string" ? json.secret : null);
    setNewEndpointUrl("");
    setNotice("Endpoint registered — copy the secret now. It won’t be shown again.");
    applyLoaded(await load());
  }

  async function deleteEndpoint(id: string) {
    setError(null);
    const res = await fetch(`/api/v1/webhook-endpoints/${id}`, { method: "DELETE" });
    setPendingDeleteEndpoint(null);
    if (!res.ok) {
      const json = await readJson(res);
      setError(typeof json.error === "string" ? json.error : "That didn’t save right now.");
      return;
    }
    setNotice("Endpoint deleted.");
    applyLoaded(await load());
  }

  if (signedIn === false) {
    return (
      <section className="rounded-2xl border border-dashed border-white/15 p-6">
        <p className="text-[#f3ecdf]">Sign in with Discord to manage API keys and webhook endpoints.</p>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {notice ? <p className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-4 py-2 text-sm text-emerald-200">{notice}</p> : null}
      {error ? <p className="rounded-xl border border-red-400/30 bg-red-400/10 px-4 py-2 text-sm text-red-200">{error}</p> : null}

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h2 className="font-serif text-2xl">API keys</h2>
        <p className="mt-1 text-sm text-[#b3a694]">
          A key acts as you — it can create checkouts for your listings and read your orders. Only the hash is stored; the key itself is shown once, when you create it.
        </p>
        {newKeyValue ? (
          <div className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3">
            <p className="text-sm font-semibold text-amber-200">Your new key — copy it now, it won’t be shown again.</p>
            <div className="mt-2 flex items-center gap-2">
              <code className="break-all rounded bg-black/40 px-2 py-1 text-sm text-[#f3ecdf]">{newKeyValue}</code>
              <CopyButton value={newKeyValue} />
            </div>
          </div>
        ) : null}
        <form onSubmit={createKey} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            value={newKeyName}
            onChange={(event) => setNewKeyName(event.target.value)}
            placeholder="Key name — e.g. My storefront"
            maxLength={80}
            className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm text-[#f3ecdf] placeholder:text-[#b3a694]/60"
          />
          <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#f3ecdf] px-4 py-2 text-sm font-semibold text-[#1c1814] hover:bg-white">
            <Plus className="size-4 shrink-0" aria-hidden />
            Create key
          </button>
        </form>
        {keys.length === 0 ? (
          <p className="mt-3 text-sm text-[#b3a694]">No keys yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {keys.map((key) => (
              <li key={key.id} className="flex flex-col gap-1 rounded-xl border border-white/10 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-semibold text-[#f3ecdf]">
                    {key.name} <span className="font-normal text-[#b3a694]">· {key.keyPrefix}…</span>
                  </p>
                  <p className="text-xs text-[#b3a694]">
                    {key.scopes.join(", ")} · created {new Date(key.createdAt).toLocaleDateString()}
                    {key.lastUsedAt ? ` · last used ${new Date(key.lastUsedAt).toLocaleDateString()}` : " · never used"}
                    {key.revokedAt ? " · revoked" : ""}
                  </p>
                </div>
                {key.revokedAt ? null : (
                  <button type="button" onClick={() => setPendingRevoke(key.id)} className="inline-flex items-center gap-1 self-start rounded-lg border border-red-400/40 px-3 py-1 text-xs text-red-200 hover:bg-red-400/10 sm:self-auto">
                    <X className="size-3.5 shrink-0" aria-hidden />
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#1c1814]/80 p-4">
        <h2 className="font-serif text-2xl">Webhook endpoints</h2>
        <p className="mt-1 text-sm text-[#b3a694]">
          Charsi posts a signed event to your URL whenever one of your listings sells, a subscription renews, or one is cancelled. Verify the HMAC signature with the secret shown once at registration.
        </p>
        {newEndpointSecret ? (
          <div className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3">
            <p className="text-sm font-semibold text-amber-200">Your endpoint secret — copy it now, it won’t be shown again.</p>
            <div className="mt-2 flex items-center gap-2">
              <code className="break-all rounded bg-black/40 px-2 py-1 text-sm text-[#f3ecdf]">{newEndpointSecret}</code>
              <CopyButton value={newEndpointSecret} />
            </div>
          </div>
        ) : null}
        <form onSubmit={createEndpoint} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            value={newEndpointUrl}
            onChange={(event) => setNewEndpointUrl(event.target.value)}
            placeholder="https://your-site.example.com/charsi-webhooks"
            inputMode="url"
            className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-sm text-[#f3ecdf] placeholder:text-[#b3a694]/60"
          />
          <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#f3ecdf] px-4 py-2 text-sm font-semibold text-[#1c1814] hover:bg-white">
            <Plus className="size-4 shrink-0" aria-hidden />
            Add endpoint
          </button>
        </form>
        {endpoints.length === 0 ? (
          <p className="mt-3 text-sm text-[#b3a694]">No endpoints yet. New endpoints subscribe to all three events: sale.completed, subscription.renewed, subscription.cancelled.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {endpoints.map((endpoint) => (
              <li key={endpoint.id} className="flex flex-col gap-1 rounded-xl border border-white/10 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="break-all text-sm font-semibold text-[#f3ecdf]">{endpoint.url}</p>
                  <p className="text-xs text-[#b3a694]">
                    {endpoint.events.join(", ")}
                    {endpoint.guildId ? ` · server ${endpoint.guildId}` : ""}
                  </p>
                </div>
                <button type="button" onClick={() => setPendingDeleteEndpoint(endpoint.id)} className="inline-flex items-center gap-1 self-start rounded-lg border border-red-400/40 px-3 py-1 text-xs text-red-200 hover:bg-red-400/10 sm:self-auto">
                  <Trash2 className="size-3.5 shrink-0" aria-hidden />
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmAction
        open={pendingRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRevoke(null);
        }}
        title={`Revoke ${pendingKey ? pendingKey.name : "this key"}?`}
        body="The key stops working immediately — anything using it will start failing, and it can't be un-revoked."
        confirmLabel="Revoke key"
        cancelLabel="Keep key"
        onConfirm={() => {
          if (pendingRevoke) void revokeKey(pendingRevoke);
        }}
      />
      <ConfirmAction
        open={pendingDeleteEndpoint !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteEndpoint(null);
        }}
        title="Delete this endpoint?"
        body={
          pendingEndpoint
            ? `${pendingEndpoint.url} will stop receiving events, and its secret is gone too — you'd need to register the endpoint again.`
            : "This endpoint will stop receiving events."
        }
        confirmLabel="Delete endpoint"
        cancelLabel="Keep endpoint"
        onConfirm={() => {
          if (pendingDeleteEndpoint) void deleteEndpoint(pendingDeleteEndpoint);
        }}
      />
    </div>
  );
}
