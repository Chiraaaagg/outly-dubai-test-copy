import type { Payment } from "@prisma/client";
import type { GatewayAccount, GatewayPaymentSnapshot } from "./contracts";

/**
 * What the provider says against what Outly bound the payment to; null when
 * everything agrees. The environment is compared too: some providers use the
 * same account id in test and live mode (CR-B3-12).
 */
export function bindingMismatch(p: Pick<Payment, "provider" | "providerAccountId" | "environment" | "currency" | "amountMinor" | "providerOrderId" | "gatewayOrderId">, s: GatewayPaymentSnapshot, a: GatewayAccount): string | null {
  if (p.provider !== a.provider) return "provider_mismatch";
  if (p.environment !== a.environment) return "environment_mismatch";
  if (s.accountId !== a.accountId || p.providerAccountId !== a.accountId) return "account_mismatch";
  if (s.currency !== p.currency) return "currency_mismatch";
  if (s.amountMinor !== p.amountMinor) return "amount_mismatch";
  const boundOrder = p.providerOrderId ?? p.gatewayOrderId;
  if (!boundOrder || s.providerOrderId !== boundOrder) return "order_mismatch";
  if (s.capturedMinor > s.amountMinor || s.refundedMinor > s.capturedMinor) return "amounts_inconsistent";
  return null;
}
