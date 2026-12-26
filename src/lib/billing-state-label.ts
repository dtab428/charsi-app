import { billingLabel, type GuildConfig } from "./guild-config";

/**
 * Pure: the same billing state billingLabel renders, with the fee math
 * taken out (IA restructure slice 5, §4.4). The fee math ("$19/mo +
 * 2% per sale, ~5% total with Stripe") lives in the "Plan pricing"
 * tooltip on the billing line instead — one tap away on /servers/my
 * and the storefront settings page, not a visible paragraph.
 *
 * Derived from billingLabel by removing exactly the fee-math
 * fragments, so the two can never disagree on the status wording;
 * the unit tests pin every status. The join flow and the subscription
 * receipt keep billingLabel, where the rate is part of the decision
 * and the record, not secondary info.
 */
export function billingStateLabel(config: Pick<GuildConfig, "billingStatus" | "pilotStartedAt" | "cancelAt">, now = new Date()): string {
  return billingLabel(config, now)
    .replace(", then $19/mo + 2% per sale", "")
    .replace(" — $19/mo + 2% per sale (seller pays, ~5% total with Stripe)", "");
}
