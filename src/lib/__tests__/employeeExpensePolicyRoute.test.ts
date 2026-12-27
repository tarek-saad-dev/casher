import {beforeEach,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {GET,PATCH} from '@/app/api/admin/employees/[id]/expense-policy/route';
const h=vi.hoisted(()=>({manager:true,save:vi.fn(),read:vi.fn()}));
vi.mock('@/lib/api-auth',()=>({requirePageAccess:async()=>({ok:true,tenantId:'tenant-a',userId:9,roles:[h.manager?'manager':'cashier']}),isAuthResult:(a:{ok?:boolean})=>a?.ok===true}));
vi.mock('@/lib/db',()=>({getPool:async()=>({})}));
vi.mock('@/lib/hr/employeeExpensePolicy',()=>({readEmployeeExpensePolicy:h.read,saveEmployeeExpensePolicy:h.save,EmployeeExpensePolicyError:class extends Error{}}));
const context={params:Promise.resolve({id:'5'})};
const req=(input:object)=>new NextRequest('http://localhost/api/admin/employees/5/expense-policy',{method:'PATCH',body:JSON.stringify(input)});
describe('manager employee expense policy control',()=>{
  beforeEach(()=>{h.manager=true;h.save.mockReset();h.read.mockReset();h.read.mockResolvedValue({employeeId:5,allowExpenses:true});h.save.mockResolvedValue({employeeId:5,allowExpenses:false});});
  it('loads the exact employee and saves from the signed tenant/actor',async()=>{
    expect(await (await GET(new NextRequest('http://localhost'),context)).json()).toEqual({employeeId:5,allowExpenses:true});
    expect(h.read).toHaveBeenCalledWith({},'tenant-a',5);
    const r=await PATCH(req({allowExpenses:false}),context);
    expect(r.status).toBe(200);expect(h.save).toHaveBeenCalledWith('tenant-a',5,false,9);
  });
  it('rejects a cashier and malformed values without writing',async()=>{
    h.manager=false;expect((await PATCH(req({allowExpenses:false}),context)).status).toBe(403);
    h.manager=true;expect((await PATCH(req({allowExpenses:'false'}),context)).status).toBe(400);
    expect(h.save).not.toHaveBeenCalled();
  });
});
