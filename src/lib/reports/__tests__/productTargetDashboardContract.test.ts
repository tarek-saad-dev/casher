import { expect, it } from 'vitest';
import { buildProductTargetSnapshot } from '../productTargetContract';
import { buildProductTargetDashboard } from '../productTargetDashboardContract';

const scope={tenantId:'cut',branchId:7,month:'2026-12'};
const sale=(invoiceId:number, employeeId:number, costSnapshotCents:number|null, net:number)=>({
  snapshot:buildProductTargetSnapshot({sale:{tenantId:'cut',branchId:7,invoiceType:'مبيعات',invoiceId},
    revision:1, seller:{tenantId:'cut',branchId:7,employeeId,active:true},businessDate:'2026-12-21',finalNetCents:net,
    lines:[{lineId:invoiceId,type:'product',costSnapshotCents}]})!,
  products:[{productId:invoiceId,unitsMilli:1000,netCents:net}],
});
const allocated={allocationId:91,payoutCashMoveId:777,employeeId:1,tenantId:'cut',branchId:7,payrollMonth:'2026-12',cents:700};
it('ranks by net, does not offset one seller overpayment against another seller dues, and suppresses incomplete historical margin',()=>{
  const view=buildProductTargetDashboard(scope,[sale(1,1,1000,2000),sale(2,2,null,3000)],[allocated])!;
  expect(view.products.map(p=>p.id)).toEqual([2,1]);
  expect(view.sellers.map(p=>p.id)).toEqual([2,1]);
  expect(view).toMatchObject({netCents:5000,earnedCents:1000,paidCents:700,outstandingCents:600,
    excessAllocatedCents:300,missingCostCount:1,cogsCents:null,profitCents:null});
});
it('rejects another tenant/branch, duplicate sale/allocation, and nonreconciling line totals',()=>{
  const entry=sale(1,1,1000,2000);
  expect(buildProductTargetDashboard(scope,[entry],[])).toMatchObject({cogsCents:1000,profitCents:600});
  expect(buildProductTargetDashboard(scope,[entry,entry],[])).toBeNull();
  expect(buildProductTargetDashboard({...scope,branchId:8},[entry],[])).toBeNull();
  expect(buildProductTargetDashboard(scope,[entry],[allocated,{...allocated,tenantId:'other'}])).toBeNull();
  expect(buildProductTargetDashboard(scope,[entry],[allocated,allocated])).toBeNull();
  expect(buildProductTargetDashboard(scope,[{...entry,products:[{productId:1, unitsMilli:1,netCents:10}]}],[])).toBeNull();
});
