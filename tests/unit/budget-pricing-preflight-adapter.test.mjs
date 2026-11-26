// Runs with Node 24's TS stripping; mock only I/O boundaries, not admission logic.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";

const state = globalThis.__budgetPricingTest = {
  cap: 10, monthly: null, row: null, calls: [], optOut: false,
  limitError: false, priceError: false,
};
const mocks = {
  "@/domain/costRules": `export function checkBudget() {
    if(globalThis.__budgetPricingTest.limitError) throw Error('private config');
    return {activeLimitUsd:globalThis.__budgetPricingTest.cap}; }`,
  "@/lib/db/keyQuota": `export const getKeyQuotaLimits=()=>({monthlyAmountUsd:globalThis.__budgetPricingTest.monthly});`,
  "@/shared/utils/featureFlags": `export const isFeatureFlagEnabled=()=>globalThis.__budgetPricingTest.optOut;`,
  "./costCalculator": `export async function resolvePricingRow(provider,model) {
    const s=globalThis.__budgetPricingTest; s.calls.push([provider,model]);
    if(s.priceError) throw Error('private pricing'); return s.row; }`,
  "./flatRateProviders": `export const isFlatRateProvider=(provider)=>provider==='opencode-go';`,
  "@omniroute/open-sse/utils/error.ts": `export const errorResponse=(status,message,c)=>new Response(JSON.stringify({error:{message,...c}}),{status});`,
};
registerHooks({ resolve(specifier, context, next) {
  if (Object.hasOwn(mocks, specifier)) return {url:'data:text/javascript,'+encodeURIComponent(mocks[specifier]),shortCircuit:true};
  if (specifier === "@omniroute/open-sse/services/resolvedModelAccess.ts") return {url:new URL('../../open-sse/services/resolvedModelAccess.ts',import.meta.url).href,shortCircuit:true};
  if (specifier === "./budgetPricingPreflightDecision") return {url:new URL('../../src/lib/usage/budgetPricingPreflightDecision.ts',import.meta.url).href,shortCircuit:true};
  return next(specifier,context);
}});
const { rejectIfBudgetPricingUnknown: admit } = await import('../../src/lib/usage/budgetPricingPreflight.ts');
const { isLocalModelPolicyResponse } = await import('../../open-sse/services/resolvedModelAccess.ts');

test.beforeEach(()=>Object.assign(state,{cap:10,monthly:null,row:null,calls:[],optOut:false,limitError:false,priceError:false}));

test('missing tariff is a candidate-local 503, not a budget reset or 429',async()=>{
  const r=await admit({id:'test-key'},'xkiro','cohere/command-a');
  assert.equal(r.status,503);
  assert.equal(isLocalModelPolicyResponse(r),true);
  assert.equal((await r.json()).error.code,'MODEL_PRICING_MISSING');
  assert.deepEqual(state.calls,[['xkiro','cohere/command-a']]);
  assert.equal(state.cap,10);
});
test('monthly USD quota requires pricing even without a daily budget',async()=>{
  state.cap=0; state.monthly=100;
  assert.equal((await admit({id:'test-key'},'llm7','unknown')).status,503);
});
test('enabled per-key USD usage limits require pricing',async()=>{
  state.cap=0;
  assert.equal((await admit({id:'test-key',usageLimitEnabled:true,weeklyUsageLimitUsd:5},'llm7','unknown')).status,503);
});
test('unlimited and anonymous calls do not look up pricing',async()=>{
  state.cap=0;
  assert.equal(await admit({id:'test-key'},'llm7','unknown'),null);
  assert.equal(await admit(null,'llm7','unknown'),null);
  assert.deepEqual(state.calls,[]);
});
test('flat-rate plans stay eligible independently of pricing storage',async()=>{
  state.limitError=true;
  assert.equal(await admit({id:'test-key'},'opencode-go','unknown'),null);
  assert.deepEqual(state.calls,[]);
});
test('explicit zero prices and newly repaired prices are admitted',async()=>{
  state.row={input:0,output:0};
  assert.equal(await admit({id:'test-key'},'llm7','zero'),null);
  state.row={input:0.03,output:0.03};
  assert.equal(await admit({id:'test-key'},'llm7','nemo'),null);
});
test('configuration and pricing errors refuse without disclosing internals',async()=>{
  for(const field of ['limitError','priceError']) {
    state[field]=true;
    const r=await admit({id:'test-key'},'llm7','unknown');
    assert.equal(r.status,503);
    assert.equal(isLocalModelPolicyResponse(r),true);
    assert.doesNotMatch(await r.text(),/private/);
    state[field]=false;
  }
});
test('handler invokes admission with resolved model before credential acquisition',()=>{
  const src=fs.readFileSync(new URL('../../src/sse/handlers/chat.ts',import.meta.url),'utf8');
  const start=src.indexOf('async function handleSingleModelChat(');
  const gate=src.indexOf('await rejectIfBudgetPricingUnknown(apiKeyInfo, provider, model)',start);
  assert.ok(gate>start);
  assert.ok(gate<src.indexOf('getProviderCredentialsWithQuotaPreflight(',start));
});
