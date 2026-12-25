"use client";

import { useMemo, useState } from "react";
import { loadStripe, type Stripe } from "@stripe/stripe-js";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { Button } from "@/components/ui/button";
import { Check, CreditCard, Plus, Save, Trash2, X } from "lucide-react";
import { ConfirmAction } from "@/components/confirm-action";
import { paymentMethodLabel, type SavedPaymentMethod } from "@/lib/saved-payment-method-display";

/**
 * Saved cards, picked or managed (Dan Dec 25, 2026, ~03:50am).
 *
 * - mode "pick" (join step 4): choose a saved card — radio list —
 *   or add a new one. Renders the hidden `paymentMethodId` input the
 *   surrounding subscribe form posts, plus the form's submit button,
 *   disabled until a card is chosen. The trial still takes a card:
 *   the submit never fires without one.
 * - mode "manage" (server settings → Plan & billing): the same list
 *   with add / remove / set-default, no submit button.
 *
 * Adding a card is Stripe's own flow: POST /api/payment-methods/
 * setup-intent returns a SetupIntent client secret, Stripe.js
 * Payment Element collects the card in the browser, confirmSetup
 * attaches it to the Stripe customer, and POST /api/payment-methods
 * records only the payment-method id + display fields (brand, last4,
 * expiry). A card number never touches Charsi. Test card 4242 works
 * end to end in Preview (test keys); no real money moves.
 *
 * Free-only rule (Dan Dec 25 ~03:51am): Stripe.js + SetupIntent are
 * Stripe's own no-monthly-fee machinery. No paid service is used.
 */

const stripePromises = new Map<string, Promise<Stripe | null>>();

function stripePromise(key: string): Promise<Stripe | null> {
  let promise = stripePromises.get(key);
  if (!promise) {
    promise = loadStripe(key);
    stripePromises.set(key, promise);
  }
  return promise;
}

type PickerProps = {
  publishableKey: string | null;
  initialCards: SavedPaymentMethod[];
  mode: "pick" | "manage";
  /** The submit button label in pick mode. */
  submitLabel?: string;
};

export function PaymentMethodPicker({ publishableKey, initialCards, mode, submitLabel }: PickerProps) {
  const [cards, setCards] = useState<SavedPaymentMethod[]>(initialCards);
  const [selectedId, setSelectedId] = useState<string | null>(initialCards.find((c) => c.isDefault)?.stripePaymentMethodId ?? initialCards[0]?.stripePaymentMethodId ?? null);
  const [adding, setAdding] = useState(false);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);

  const stripe = useMemo(() => (publishableKey ? stripePromise(publishableKey) : null), [publishableKey]);

  async function refresh() {
    const response = await fetch("/api/payment-methods");
    const payload = (await response.json().catch(() => null)) as { cards?: SavedPaymentMethod[] } | null;
    if (response.ok && payload?.cards) {
      setCards(payload.cards);
      return payload.cards;
    }
    return null;
  }

  async function startAdd() {
    setBusy(true);
    setError(null);
    const response = await fetch("/api/payment-methods/setup-intent", { method: "POST" });
    const payload = (await response.json().catch(() => null)) as { clientSecret?: string; error?: string } | null;
    if (!response.ok || !payload?.clientSecret) {
      setError(payload?.error ?? "Adding a card isn’t available right now.");
      setBusy(false);
      return;
    }
    setClientSecret(payload.clientSecret);
    setAdding(true);
    setBusy(false);
  }

  async function onCardSaved(paymentMethodId: string) {
    const response = await fetch("/api/payment-methods", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paymentMethodId }),
    });
    const payload = (await response.json().catch(() => null)) as { card?: SavedPaymentMethod; error?: string } | null;
    if (!response.ok || !payload?.card) {
      setError(payload?.error ?? "That card didn’t save.");
      return;
    }
    const list = (await refresh()) ?? [...cards, payload.card];
    setCards(list);
    setSelectedId(payload.card.stripePaymentMethodId);
    setAdding(false);
    setClientSecret(null);
    setNotice(`Saved ${paymentMethodLabel(payload.card)} — it’s now your ${payload.card.isDefault ? "default" : "selected"} card.`);
  }

  async function makeDefault(paymentMethodId: string) {
    setBusy(true);
    setError(null);
    const response = await fetch(`/api/payment-methods/${encodeURIComponent(paymentMethodId)}/default`, { method: "POST" });
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    if (!response.ok) {
      setError(payload?.error ?? "That card couldn’t be made the default.");
      setBusy(false);
      return;
    }
    await refresh();
    setBusy(false);
  }

  async function removeCard(paymentMethodId: string) {
    setBusy(true);
    setError(null);
    const response = await fetch(`/api/payment-methods/${encodeURIComponent(paymentMethodId)}`, { method: "DELETE" });
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    setPendingRemove(null);
    if (!response.ok) {
      setError(payload?.error ?? "That card couldn’t be removed.");
      setBusy(false);
      return;
    }
    const list = (await refresh()) ?? cards.filter((c) => c.stripePaymentMethodId !== paymentMethodId);
    setCards(list);
    if (selectedId === paymentMethodId) {
      setSelectedId(list.find((c) => c.isDefault)?.stripePaymentMethodId ?? list[0]?.stripePaymentMethodId ?? null);
    }
    setBusy(false);
  }

  const selected = cards.find((c) => c.stripePaymentMethodId === selectedId) ?? null;
  const pendingCard = cards.find((c) => c.stripePaymentMethodId === pendingRemove) ?? null;

  return (
    <div className="flex flex-col gap-3">
      {cards.length === 0 ? (
        <p className="text-sm text-[#b3a694]">No saved cards yet.</p>
      ) : (
        <div className="flex flex-col gap-2" role={mode === "pick" ? "radiogroup" : undefined} aria-label="Saved cards">
          {cards.map((card) => (
            <div key={card.stripePaymentMethodId} className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 px-3 py-2">
              {mode === "pick" ? (
                <input
                  type="radio"
                  name="saved-card"
                  checked={selectedId === card.stripePaymentMethodId}
                  onChange={() => setSelectedId(card.stripePaymentMethodId)}
                  aria-label={paymentMethodLabel(card)}
                  className="accent-[#d4a574]"
                />
              ) : null}
              <span className="text-sm text-[#f3ecdf]">{paymentMethodLabel(card)}</span>
              {card.isDefault ? (
                <span className="rounded-full border border-[#d4a574]/50 px-2 py-0.5 text-[10px] font-medium tracking-wide text-[#ecd0ab] uppercase">Default</span>
              ) : mode === "manage" ? (
                <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={() => void makeDefault(card.stripePaymentMethodId)}>
                  <Check className="size-4 shrink-0" aria-hidden />
                  Make default
                </Button>
              ) : null}
              {mode === "manage" ? (
                <Button type="button" size="sm" variant="destructive" className="gap-1.5" disabled={busy} onClick={() => setPendingRemove(card.stripePaymentMethodId)}>
                  <Trash2 className="size-4 shrink-0" aria-hidden />
                  Remove
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {adding && clientSecret && stripe ? (
        <Elements stripe={stripe} options={{ clientSecret }}>
          <AddCardForm
            onSaved={(paymentMethodId) => void onCardSaved(paymentMethodId)}
            onCancel={() => {
              setAdding(false);
              setClientSecret(null);
            }}
          />
        </Elements>
      ) : publishableKey ? (
        <div>
          <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={() => void startAdd()}>
            <Plus className="size-4 shrink-0" aria-hidden />
            {busy ? "Starting…" : cards.length === 0 ? "Add a card" : "Add a new card"}
          </Button>
          {cards.length === 0 ? <p className="mt-1 text-xs text-[#b3a694]">Test mode: use card 4242 4242 4242 4242, any future date, any CVC.</p> : null}
        </div>
      ) : (
        <p className="text-xs text-[#b3a694]">Adding a card needs Stripe test mode — use a Preview deploy, where the test keys live.</p>
      )}

      {notice ? <p className="text-sm text-[#ecd0ab]">{notice}</p> : null}
      {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}

      {mode === "pick" ? (
        <>
          <input type="hidden" name="paymentMethodId" value={selected?.stripePaymentMethodId ?? ""} />
          <button
            type="submit"
            disabled={!selected}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#d4a574] px-3 py-2 text-sm font-medium text-[#1c1814] hover:bg-[#e2bd8d] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CreditCard className="size-4 shrink-0" aria-hidden />
            {submitLabel ?? "Start the free pilot + set up the $19/month subscription"}
          </button>
          {!selected ? <p className="text-xs text-[#b3a694]">Pick a saved card or add a new one — the free pilot needs a card on file before it starts.</p> : null}
        </>
      ) : null}

      <ConfirmAction
        open={pendingRemove !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        title={`Remove ${pendingCard ? paymentMethodLabel(pendingCard) : "this card"}?`}
        body="It won't be available for checkout anymore — you'd need to add it again to use it."
        confirmLabel="Remove card"
        cancelLabel="Keep card"
        onConfirm={() => {
          if (pendingRemove) void removeCard(pendingRemove);
        }}
        busy={busy}
      />
    </div>
  );
}

function AddCardForm({ onSaved, onCancel }: { onSaved: (paymentMethodId: string) => void; onCancel: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!stripe || !elements) return;
    setBusy(true);
    setError(null);
    const result = await stripe.confirmSetup({ elements, confirmParams: {}, redirect: "if_required" });
    if (result.error) {
      setError(result.error.message ?? "That card couldn’t be saved.");
      setBusy(false);
      return;
    }
    const paymentMethodId = typeof result.setupIntent?.payment_method === "string" ? result.setupIntent.payment_method : null;
    if (!paymentMethodId) {
      setError("Stripe didn’t return a card — try again.");
      setBusy(false);
      return;
    }
    setBusy(false);
    onSaved(paymentMethodId);
  }

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-white/10 p-3">
      <PaymentElement />
      {error ? <p className="text-sm text-[#e8a0a0]">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" className="gap-1.5" disabled={busy || !stripe || !elements} onClick={() => void save()}>
          <Save className="size-4 shrink-0" aria-hidden />
          {busy ? "Saving…" : "Save this card"}
        </Button>
        <Button type="button" size="sm" variant="outline" className="gap-1.5" disabled={busy} onClick={onCancel}>
          <X className="size-4 shrink-0" aria-hidden />
          Cancel
        </Button>
      </div>
      <p className="text-xs text-[#b3a694]">Your card goes straight to Stripe — Charsi never sees or stores the number, only the last 4 digits for display.</p>
    </div>
  );
}
