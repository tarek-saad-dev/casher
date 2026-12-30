import assert from 'node:assert/strict';
import { it } from 'vitest';
import { inspectPartnerProductAttribution, type PartnerProductAttributionInput } from '../partnerProductAttributionReadiness';

const known:PartnerProductAttributionInput = {
  month:'2026-12', salaryMinor:10000, unifiedTargetMinor:5000,
  ordinaryTargetMinor:3000, productTargetNetMinor:2000,
  withdrawalMinor:0, provenProductWithdrawalMinor:0, provenOrdinaryWithdrawalMinor:0,
  settlementMovementMinor:0, provenProductSettlementMinor:0, provenOrdinarySettlementMinor:0,
  productExposure:'present-or-possible',
};
const inspect=(overrides:Partial<PartnerProductAttributionInput>={})=>inspectPartnerProductAttribution({...known,...overrides});

it('does not recalculate historical months',()=>{
  assert.deepEqual(inspect({month:'2026-11'}),{state:'historical-preserved'});
  assert.deepEqual(inspect({month:'2025-12'}),{state:'historical-preserved'});
});

it('separates earned ordinary cost without changing the combined balance',()=>{
  assert.deepEqual(inspect(),{state:'ready',ordinaryAccruedMinor:13000,combinedAccruedMinor:15000,
    productTargetNetMinor:2000,unattributedWithdrawalMinor:0,unattributedSettlementMinor:0});
  const result=inspect({month:'2027-01',unifiedTargetMinor:2000,productTargetNetMinor:-1000});
  assert.equal(result.state,'ready');
  if(result.state==='historical-preserved') assert.fail();
  assert.equal(result.ordinaryAccruedMinor,13000);
  assert.equal(result.combinedAccruedMinor,12000);
});

it('does not infer product allocation from a unified withdrawal',()=>{
  const result=inspect({withdrawalMinor:15000});
  assert.equal(result.state,'requires-cost-center-proof');
  if(result.state==='historical-preserved') assert.fail();
  assert.equal(result.ordinaryAccruedMinor,13000);
  assert.equal(result.unattributedWithdrawalMinor,15000);
  assert.equal('partnerCostMinor' in result,false);
});

it('recognizes only exact supplied separate cash evidence, not the amount alone',()=>{
  const result=inspect({withdrawalMinor:15000,provenOrdinaryWithdrawalMinor:13000,provenProductWithdrawalMinor:2000});
  assert.equal(result.state,'ready');
  const missing=inspect({withdrawalMinor:15000,provenProductWithdrawalMinor:2000});
  assert.equal(missing.state,'requires-cost-center-proof');
  if(missing.state==='historical-preserved') assert.fail();
  assert.equal(missing.unattributedWithdrawalMinor,13000);
});

it('does not infer what an untyped inter-branch/month carryover funded',()=>{
  const result=inspect({settlementMovementMinor:5000});
  assert.equal(result.state,'requires-cost-center-proof');
  if(result.state==='historical-preserved') assert.fail();
  assert.equal(result.unattributedSettlementMinor,5000);
  assert.equal(inspect({settlementMovementMinor:5000,provenProductSettlementMinor:2000,provenOrdinarySettlementMinor:3000}).state,'ready');
});

it('assumes neither missing scope proof nor zero new product earnings are absence of product exposure',()=>{
  const result=inspect({unifiedTargetMinor:3000,productTargetNetMinor:0,productExposure:'unknown',withdrawalMinor:5000});
  assert.equal(result.state,'requires-cost-center-proof');
  assert.equal(inspect({unifiedTargetMinor:3000,productTargetNetMinor:0,productExposure:'present-or-possible',settlementMovementMinor:100}).state,'requires-cost-center-proof');
  // A caller must prove no product obligation can affect this employee and period, including carryovers.
  assert.equal(inspect({unifiedTargetMinor:3000,productTargetNetMinor:0,productExposure:'none-proven',withdrawalMinor:5000}).state,'ready');
});

it('rejects inconsistent ledger totals, allocations, and invalid currency evidence',()=>{
  assert.throws(()=>inspect({unifiedTargetMinor:5001}));
  assert.throws(()=>inspect({withdrawalMinor:100,provenProductWithdrawalMinor:101}));
  assert.throws(()=>inspect({settlementMovementMinor:100,provenProductSettlementMinor:50,provenOrdinarySettlementMinor:51}));
  assert.throws(()=>inspect({productExposure:'none-proven'}));
  assert.throws(()=>inspect({month:'2026-13'}));
  assert.throws(()=>inspect({salaryMinor:0.5}));
  assert.throws(()=>inspect({salaryMinor:Number.MAX_SAFE_INTEGER}));
});
