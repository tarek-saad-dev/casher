import fs from 'node:fs';
import {describe,it,expect,vi} from 'vitest';
const read=(p:string)=>fs.readFileSync(p,'utf8');
describe('unified referral refund and durable POS request wiring',()=>{
  it.each(['src/apps/pos/application/createSale.ts','src/lib/sales/legacyRouteSaleCreate.ts'])('reserves before the writer and completes before commit: %s',p=>{
    const s=read(p),a=s.indexOf('await reserveSaleRequest(transaction'),b=s.indexOf('const { invID, invType, targetRecalcScopes } = await execute'),c=s.indexOf('await completeSaleRequest(transaction');
    expect(a).toBeGreaterThan(-1);expect(b).toBeGreaterThan(a);expect(c).toBeGreaterThan(b);
    expect(s.indexOf('await transaction.commit()',c)).toBeGreaterThan(c);
    expect(s.indexOf('return reservation.result')).toBeLessThan(b);
  });
  it('probes prior request before opening a new sale, and skips handoff on replay',()=>{
    const s=read('src/app/api/sales/route.ts');
    expect(s.indexOf('await lookupCommittedSaleReplay')).toBeLessThan(s.indexOf('await resolveBranchDayAndShiftForWrite'));
    expect(s.indexOf('if (result.replayed)')).toBeLessThan(s.indexOf('await markHandoffCharged'));
  });
  it('keeps December guards and referral reversal inside audited mutation',()=>{
    const s=read('src/app/api/sales/[id]/route.ts');
    expect(s).toContain('await assertReferralInvoiceNotMutated(transaction, String(sessionUser.TenantId), invID)');
    expect(s).toContain('await getReferralRefundAuditSnapshot(transaction, String(session.TenantId), invID)');
    expect(s.indexOf("await guardDecemberInvoiceMutation(transaction, invID, 'delete')")).toBeLessThan(s.indexOf('await reverseReferralInvoiceOnFullRefund(transaction'));
    expect(s.indexOf('await reverseReferralInvoiceOnFullRefund(transaction')).toBeLessThan(s.indexOf('? deleteSale(transaction'));
  });
});

const cleanup=vi.hoisted(()=>({query:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn()}));
vi.mock('mssql',()=>({default:{
  Transaction:class{
    begin(...args:unknown[]){return cleanup.begin(...args);}
    commit(){return cleanup.commit();}
    rollback(){return cleanup.rollback();}
    request(){return {input(){return this;},query(q:string){return cleanup.query(q);}};}
  },
  ISOLATION_LEVEL:{SERIALIZABLE:4},
  NVarChar:()=>({}),UniqueIdentifier:'UUID',Int:'INT',
}}));
import {purgeSmokeTenant} from '../../../scripts/drvo/smokeTenantPurge';
const stageIdentity={recordset:[{db:'last132_agent',login:'drvo_agent',xs:1,tc:1}]};
const fakePool={} as import('mssql').ConnectionPool;
function resetCleanup(){
  for(const fn of Object.values(cleanup))fn.mockReset();
  cleanup.begin.mockResolvedValue(undefined);
  cleanup.commit.mockResolvedValue(undefined);
  cleanup.rollback.mockResolvedValue(undefined);
}
describe('atomic synthetic cleanup',()=>{
  it('refuses production SQL before even looking up the tenant',async()=>{
    resetCleanup();
    cleanup.query.mockResolvedValueOnce({recordset:[{db:'last132',login:'drvo_agent',xs:1,tc:1}]});
    await expect(purgeSmokeTenant(fakePool,'DRVO_0123456789')).rejects.toThrow('dedicated staging SQL');
    expect(cleanup.query).toHaveBeenCalledTimes(1);
    expect(cleanup.rollback).toHaveBeenCalledOnce();
    expect(cleanup.commit).not.toHaveBeenCalled();
  });
  it('refuses incompatible session settings without changing them',async()=>{
    resetCleanup();
    cleanup.query.mockResolvedValueOnce(stageIdentity).mockResolvedValueOnce({recordset:[{enabled:1}]});
    await expect(purgeSmokeTenant(fakePool,'DRVO_0123456789')).rejects.toThrow('XACT_ABORT OFF');
    expect(cleanup.query).toHaveBeenCalledTimes(2);
    expect(cleanup.rollback).toHaveBeenCalledOnce();
    expect(cleanup.commit).not.toHaveBeenCalled();
  });
  it('rolls back the entire cleanup when a later deletion fails',async()=>{
    resetCleanup();
    cleanup.query.mockResolvedValueOnce(stageIdentity)
      .mockResolvedValueOnce({recordset:[{enabled:0}]})
      .mockResolvedValueOnce({recordset:[{TenantId:'11111111-1111-4111-8111-111111111111'}]})
      .mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({recordset:[]})
      .mockResolvedValueOnce({recordset:[{tbl:'dbo.First',col:'TenantId'},{tbl:'dbo.Second',col:'TenantId'}]})
      .mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({rowsAffected:[1]})
      .mockRejectedValueOnce(Object.assign(Error('unexpected SQL failure'),{number:1205}));
    await expect(purgeSmokeTenant(fakePool,'DRVO_0123456789')).rejects.toThrow('unexpected SQL failure');
    expect(cleanup.query.mock.calls[8][0]).toContain('DELETE FROM [dbo].[First]');
    expect(cleanup.query.mock.calls[9][0]).toContain('DELETE FROM [dbo].[Second]');
    expect(cleanup.rollback).toHaveBeenCalledOnce();
    expect(cleanup.commit).not.toHaveBeenCalled();
  });
  it('commits only after the exact tenant row is gone and all target deletes succeed',async()=>{
    resetCleanup();
    cleanup.query.mockResolvedValueOnce(stageIdentity)
      .mockResolvedValueOnce({recordset:[{enabled:0}]})
      .mockResolvedValueOnce({recordset:[{TenantId:'11111111-1111-4111-8111-111111111111'}]})
      .mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({recordset:[]})
      .mockResolvedValueOnce({recordset:[{tbl:'dbo.First',col:'TenantId'}]})
      .mockResolvedValueOnce({recordset:[]}).mockResolvedValueOnce({rowsAffected:[1]})
      .mockResolvedValueOnce({rowsAffected:[1]}).mockResolvedValueOnce({recordset:[{n:0}]});
    await expect(purgeSmokeTenant(fakePool,'DRVO_0123456789')).resolves.toBe(true);
    expect(cleanup.commit).toHaveBeenCalledOnce();
    expect(cleanup.rollback).not.toHaveBeenCalled();
    expect(cleanup.query.mock.calls[10][0]).toContain('SELECT COUNT(*)');
  });
});
