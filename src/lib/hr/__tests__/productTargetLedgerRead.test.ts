import { expect,it } from 'vitest';
import { employeeBalanceWithProductTarget, parseProductTargetLedgerRows, productTargetLedgerReadSql } from '../productTargetLedgerRead';

it('uses exact typed source, linked ledger, reversal proof, and parameterized authorized branch scope',()=>{
  const query=productTargetLedgerReadSql([1,2]);
  expect(query).toContain('l.BranchID IN (@productBranch0,@productBranch1)');
  expect(query).toContain('p.LedgerEntryID=l.ID');
  expect(query).toContain("l.EntryReason=N'product_target_reversal'");
  expect(query).toContain('proof.OriginalPostingID=original.PostingID');
  expect(query).toContain('l.IsVoided=0');
  expect(()=>productTargetLedgerReadSql([])).toThrow();
  expect(()=>productTargetLedgerReadSql([1,1])).toThrow();
});
it('fails closed for wrong-branch, invalid and duplicate evidence',()=>{
  const valid={empId:11,branchId:1,netMinor:'3000',invalidCount:0};
  expect(parseProductTargetLedgerRows([valid],[1])?.get('11:1')).toBe(3000);
  expect(parseProductTargetLedgerRows([valid],[2])).toBeNull();
  expect(parseProductTargetLedgerRows([{...valid,invalidCount:1}],[1])).toBeNull();
  expect(parseProductTargetLedgerRows([valid,valid],[1])).toBeNull();
  expect(parseProductTargetLedgerRows([{...valid,netMinor:null}],[1])).toBeNull();
});
it('adds verified product credits once, keeps original ordinary dues, deducts proven reversals',()=>{
  const ordinary=460.63;
  expect(employeeBalanceWithProductTarget(ordinary,3000)).toBe(490.63);
  expect(employeeBalanceWithProductTarget(ordinary,-550)).toBe(455.13);
  expect(employeeBalanceWithProductTarget(ordinary,0)).toBe(460.63);
  expect(ordinary).toBe(460.63);
});
