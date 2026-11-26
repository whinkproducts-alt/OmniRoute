import { checkBudget } from "@/domain/costRules";
import { getKeyQuotaLimits } from "@/lib/db/keyQuota";
import { isFeatureFlagEnabled } from "@/shared/utils/featureFlags";
import { resolvePricingRow } from "./costCalculator";
import { isFlatRateProvider } from "./flatRateProviders";
import { evaluateBudgetPricingPreflight } from "./budgetPricingPreflightDecision";
import { markLocalModelPolicyResponse } from "@omniroute/open-sse/services/resolvedModelAccess.ts";
import { errorResponse } from "@omniroute/open-sse/utils/error.ts";

interface BudgetedKey {
  id?: string | null;
  usageLimitEnabled?: boolean;
  dailyUsageLimitUsd?: number | null;
  weeklyUsageLimitUsd?: number | null;
  fiveHourUsageLimitUsd?: number | null;
}

/**
 * Runs after provider/model resolution, before credential acquisition or transport.
 * A missing price rejects this candidate, not the shared budget. The existing
 * post-response accounting remains the safety net if a price disappears in flight.
 * Dynamic gateways without a local tariff are intentionally ineligible for USD
 * capped keys, even if they might report a cost after the call has been purchased.
 */
export async function rejectIfBudgetPricingUnknown(
  key: BudgetedKey | null | undefined,
  provider: string,
  model: string
): Promise<Response | null> {
  if (!key?.id || isFlatRateProvider(provider)) return null;
  let requiresPricing: boolean;
  try {
    requiresPricing = checkBudget(key.id).activeLimitUsd > 0 ||
      (key.usageLimitEnabled === true && [
        key.dailyUsageLimitUsd, key.weeklyUsageLimitUsd, key.fiveHourUsageLimitUsd,
      ].some((limit) => typeof limit === "number" && limit > 0)) ||
      (getKeyQuotaLimits(key.id).monthlyAmountUsd ?? 0) > 0;
  } catch {
    return markLocalModelPolicyResponse(errorResponse(503,
      "USD limit configuration could not be read. No provider request was sent.",
      { code: "MODEL_PRICING_UNAVAILABLE" }));
  }
  const decision = await evaluateBudgetPricingPreflight({
    requiresPricing,
    flatRate: false,
    ignoreMissingPrice: isFeatureFlagEnabled("USAGE_LIMIT_IGNORE_UNPRICED"),
    lookup: () => resolvePricingRow(provider, model),
  });
  if (decision.allowed === true) return null;
  // Existing combo handling recognises this process-local marker: try the next
  // target without cooling credentials, a provider breaker, or a model lockout.
  return markLocalModelPolicyResponse(errorResponse(503, decision.reason, { code: decision.code }));
}
