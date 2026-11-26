/** Candidate-local admission: an unknown tariff must not consume a shared USD cap. */
export interface PricingAdmissionInput {
  requiresPricing: boolean;
  flatRate: boolean;
  ignoreMissingPrice?: boolean;
  lookup: () => Promise<unknown>;
}

export type PricingAdmissionDecision =
  | { allowed: true }
  | { allowed: false; code: string; reason: string };

const ALLOWED: PricingAdmissionDecision = { allowed: true };
const validRate = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export async function evaluateBudgetPricingPreflight(
  input: PricingAdmissionInput
): Promise<PricingAdmissionDecision> {
  if (!input.requiresPricing || input.flatRate) return ALLOWED;
  let row: unknown;
  try {
    row = await input.lookup();
  } catch {
    return {
      allowed: false,
      code: "MODEL_PRICING_UNAVAILABLE",
      reason: "Model pricing could not be read. No provider request was sent.",
    };
  }
  if (row == null) {
    if (input.ignoreMissingPrice) return ALLOWED;
    return {
      allowed: false,
      code: "MODEL_PRICING_MISSING",
      reason: "This model has no configured price for the key's USD limit. Add verified pricing or use a priced fallback. No provider request was sent.",
    };
  }
  const rates = row as Record<string, unknown>;
  if (
    typeof row !== "object" || Array.isArray(row) ||
    !validRate(rates.input) || !validRate(rates.output) ||
    ["cached", "reasoning", "cache_creation"].some(
      (field) => rates[field] != null && !validRate(rates[field])
    )
  ) {
    return {
      allowed: false,
      code: "MODEL_PRICING_INVALID",
      reason: "This model needs valid nonnegative input and output token prices. No provider request was sent.",
    };
  }
  return ALLOWED;
}
