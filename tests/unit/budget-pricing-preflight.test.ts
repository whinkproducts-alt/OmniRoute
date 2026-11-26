import test from "node:test";
import assert from "node:assert/strict";
import { evaluateBudgetPricingPreflight as decide } from "../../src/lib/usage/budgetPricingPreflightDecision.ts";
import { projectPublicErrorIdentifier } from "../../open-sse/utils/publicErrorIdentifiers.ts";

const capped = { requiresPricing: true, flatRate: false };

for (const code of ["MODEL_PRICING_MISSING", "MODEL_PRICING_INVALID", "MODEL_PRICING_UNAVAILABLE"]) {
  test(`public error projection preserves the diagnostic code: ${code}`, () => {
    assert.equal(projectPublicErrorIdentifier(code, "service_unavailable"), code);
  });
}

test("missing price is refused before transport, leaving a priced fallback eligible", async () => {
  const dispatched: string[] = [];
  for (const [model, row] of [["command-a", null], ["priced", { input: 0.03, output: 0.03 }]] as const) {
    const decision = await decide({ ...capped, lookup: async () => row });
    if (decision.allowed === true) { dispatched.push(model); break; }
    assert.equal(decision.code, "MODEL_PRICING_MISSING");
  }
  assert.deepEqual(dispatched, ["priced"]);
});

test("explicit zero input AND output tariffs are eligible", async () => {
  assert.deepEqual(await decide({ ...capped, lookup: async () => ({ input: 0, output: 0 }) }), { allowed: true });
});

for (const [label, row] of Object.entries({
  empty: {}, partial: { input: 0 }, negative: { input: -1, output: 0 },
  nan: { input: NaN, output: 1 }, infinity: { input: 1, output: Infinity },
  string: { input: "0", output: 0 }, bool: { input: false, output: 0 },
  array: [], primitive: 1, invalidCache: { input: 1, output: 1, cached: -1 },
})) {
  test(`invalid tariff fails closed: ${label}`, async () => {
    const result = await decide({ ...capped, lookup: async () => row });
    assert.equal(result.allowed, false);
    if (result.allowed === false) assert.equal(result.code, "MODEL_PRICING_INVALID");
  });
}

test("a lookup exception fails closed even under an explicit missing-price opt-out", async () => {
  const result = await decide({ ...capped, ignoreMissingPrice: true, lookup: async () => { throw Error("private DB detail"); } });
  assert.equal(result.allowed, false);
  if (result.allowed === false) {
    assert.equal(result.code, "MODEL_PRICING_UNAVAILABLE");
    assert.doesNotMatch(result.reason, /private DB detail/);
  }
});

test("the existing operator opt-out admits missing prices, not malformed tariffs", async () => {
  assert.equal((await decide({ ...capped, ignoreMissingPrice: true, lookup: async () => null })).allowed, true);
  assert.equal((await decide({ ...capped, ignoreMissingPrice: true, lookup: async () => ({}) })).allowed, false);
});

for (const overrides of [{ requiresPricing: false }, { flatRate: true }]) {
  test(`exempt traffic makes no pricing lookup: ${JSON.stringify(overrides)}`, async () => {
    const result = await decide({ ...capped, ...overrides, lookup: async () => { assert.fail("unexpected lookup"); } });
    assert.equal(result.allowed, true);
  });
}

test("a newly saved price takes effect on the next admission", async () => {
  let row: unknown = null;
  const lookup = async () => row;
  assert.equal((await decide({ ...capped, lookup })).allowed, false);
  row = { input: 0.01, output: 0.02 };
  assert.equal((await decide({ ...capped, lookup })).allowed, true);
});
