import { describe,it,expect,vi } from 'vitest';
vi.mock('server-only',()=>({}));
const passFixture=vi.hoisted(()=>({ready:0,probes:0,saleReads:0,usedReads:0}));
vi.mock('@/lib/db',()=>{
 const headers=[{invID:1,invType:'مبيعات',SubTotal:6,GrandTotal:0.03,DisVal:5.97,Notes:null,Notes2:null}];
 const details=[1,2,3,4,5,6].map(id=>({
    DetailID:id,detailId:id,invID:1,invType:'مبيعات',EmpID:id,empId:id,EmpName:'EMP'+id,empName:'EMP'+id,
    ProID:1,proId:1,Qty:1,qty:1,SValue:1,sValue:1,UnitPrice:1,unitPrice:1,DiscountValue:0,discountValue:0,LineTotal:1,lineTotal:1,
 }));
 class FixtureRequest {
    input(){return this}
    async query(q:string){
      if(q.includes("OBJECT_ID(N'dbo.TblClientPassUnit'")&&q.includes("OBJECT_ID(N'dbo.TblPassProduct'")){
        passFixture.probes++;
        return {recordset:[{Ready:passFixture.ready}]};
      }
      if(q.includes('FROM dbo.TblClientPass p')){passFixture.saleReads++;return {recordset:[]};}
      if(q.includes('FROM dbo.TblClientPassUnit u')){passFixture.usedReads++;return {recordset:[]};}
      if(q.includes('CutOfferRedemption'))return {recordset:[{present:0}]};
      if(q.includes('FROM dbo.TblinvServDetail d'))return {recordset:details};
      if(q.includes('FROM dbo.TblinvServHead h'))return {recordset:headers};
      throw new Error('Unexpected SQL in allocation consumer test');
    }
 }
 const request=()=>new FixtureRequest();
 return {getPool:vi.fn(async()=>({request})),sql:{Date:'Date',Int:'Int',Request:FixtureRequest}};
});
import { getEmployeesNetServiceSalesByDateRange } from '@/lib/payroll/employee-target/employee-target-sales-service';
import { getEmployeeActualInvoiceRevenueByEmployee } from '@/lib/services/employeeServicesReportService';

describe('shared exact cents allocation consumers',()=>{
 it.each([0,1])('normal target and partner employee service revenue agree for six equal lines at net 0.03 (CUT PASS schema readiness %s)',async(ready)=>{
   Object.assign(passFixture,{ready,probes:0,saleReads:0,usedReads:0});
   const target=await getEmployeesNetServiceSalesByDateRange('2026-12-25','2026-12-25',1);
   const partner=await getEmployeeActualInvoiceRevenueByEmployee(2026,12,1);
   const expected=[0,0,0,0.01,0.01,0.01];
   expect(target.sort((a,b)=>a.empId-b.empId).map(x=>x.netSalesAfterDiscount)).toEqual(expected);
   expect(partner.sort((a,b)=>a.employeeId-b.employeeId).map(x=>x.actualInvoiceRevenue)).toEqual(expected);
   expect(target.reduce((s,x)=>s+Math.round(x.netSalesAfterDiscount*100),0)).toBe(3);
   expect(partner.reduce((s,x)=>s+Math.round(x.actualInvoiceRevenue*100),0)).toBe(3);
   expect(passFixture.probes).toBe(1);
   expect(passFixture.saleReads).toBe(ready);
   expect(passFixture.usedReads).toBe(ready);
 });
});
