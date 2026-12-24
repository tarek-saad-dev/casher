import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import genuineSql from 'mssql';

const scope = vi.hoisted(() => ({
  tenant:'da1bbe10-94ab-42b3-88bf-76dd0905b201', pool:null as import('mssql').ConnectionPool | null, identityCalls:0,
}));
vi.mock('@/lib/db', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/db')>(),
  getPool:async()=>{if(!scope.pool)throw Error('Disposable SQL identity not verified');return scope.pool;},
}));
vi.mock('@/lib/session', () => ({getSession:async()=>({UserID:1})}));
vi.mock('@/lib/branch/operationalGates', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/branch/operationalGates')>(),
  resolveBranchDayAndShiftForWrite:async()=>{
    scope.identityCalls++;
    return {
    ok:true,branch:{branchId:7,branchCode:'fixture',tenantId:scope.tenant},
    day:{id:8,branchId:7,newDay:'2026-12-21',status:true},
    shift:{id:9,branchId:7,businessDayId:8,userId:1,status:true},
    };
  },
}));

describe.runIf(process.env.DEDUCTION_ROUTE_FIXTURE==='1')('canonical deduction route with genuine disposable mssql',()=>{
  it('rolls back every row on failure, then creates once across two HTTP calls and rejects changed replay',async()=>{
    const port = Number(process.env.DEDUCTION_FIXTURE_PORT);
    const password = process.env.DEDUCTION_FIXTURE_PASSWORD;
    if (!password || !Number.isInteger(port) || port<1024 || port===1433 || port===14330) throw Error('Not the ephemeral SQL port');
    if (process.env.DRVO_STAGING_DB_PASSWORD || process.env.DB_PASSWORD || process.env.CLOUD_DB_PASSWORD) throw Error('Refusing ambient database credentials');
    const pool = await new genuineSql.ConnectionPool({server:'127.0.0.1',port,user:'sa',password,
      database:'CasherDeductionRouteSmoke',options:{encrypt:false,trustServerCertificate:true},requestTimeout:15000}).connect();
    try {
      const marker = await pool.request().query("SELECT CASE WHEN DB_NAME()=N'CasherDeductionRouteSmoke' AND EXISTS(SELECT 1 FROM dbo.CasherRouteFixtureMarker WHERE ID=912) THEN 1 ELSE 0 END AS ok");
      if(marker.recordset[0]?.ok!==1)throw Error('Disposable marker missing');
      scope.pool=pool;
      vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CAPTURE_ENABLED','true');
      vi.stubEnv('EMP_LEDGER_DUAL_WRITE_ENABLED','true');
      vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CLASSIFICATION_ENABLED','true');
      vi.stubEnv('FINANCIAL_REPORT_CLASSIFICATION_ENABLED','true');
      const {POST}=await import('@/app/api/deductions/route');
      const req=(key:string,amount=25.75)=>new NextRequest('http://localhost/api/deductions',{
        method:'POST',headers:{'content-type':'application/json','idempotency-key':key},
        body:JSON.stringify({employeeId:2,paymentMethodId:3,amount}),
      });
      async function counts() {
        return (await pool.request().query(`SELECT
          (SELECT COUNT(*) FROM dbo.TblCashMove) AS cash,
          (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE EntryReason=N'deduction' AND EntryDirection=N'debit') AS debit,
          (SELECT COUNT(*) FROM dbo.TblEmpLedgerEntry WHERE EntryReason=N'advance') AS advances,
          (SELECT COUNT(*) FROM dbo.TreasuryDeductionOffsetLink) AS links,
          (SELECT COUNT(*) FROM dbo.TreasuryDeductionOffsetLeg) AS legs,
          (SELECT COUNT(*) FROM dbo.TblExpINCat WHERE CatName=N'معادلة') AS settlementCategory;`)).recordset[0];
      }
      const empty={cash:0,debit:0,advances:0,links:0,legs:0,settlementCategory:0};
      await pool.request().query("EXEC(N'CREATE TRIGGER dbo.RouteSmokeForcedFailure ON dbo.TreasuryDeductionOffsetLink AFTER INSERT AS THROW 51097, ''fixture rollback'', 1;');");
      const failed = await POST(req('da1bbe10-94ab-42b3-88bf-76dd0905b301'));
      expect(failed.status).toBe(500);
      expect((await failed.json()).error).toContain('fixture rollback');
      expect(await counts()).toEqual(empty);
      await pool.request().query('DROP TRIGGER dbo.RouteSmokeForcedFailure;');
      const key='da1bbe10-94ab-42b3-88bf-76dd0905b501';
      const callsBefore = scope.identityCalls;
      const pair=await Promise.all([POST(req(key)),POST(req(key))]);
      expect(scope.identityCalls-callsBefore).toBe(2);
      const replies=await Promise.all(pair.map(async response=>({status:response.status,body:await response.json()})));
      expect(replies.map(reply=>reply.status).sort(), JSON.stringify(replies.map(({status,body})=>({status,code:body.code,error:body.error})))).toEqual([200,201]);
      const initial=replies.find(reply=>reply.status===201)?.body;
      expect(replies.find(reply=>reply.status===200)?.body).toMatchObject({
        replayed:true,deductionInvID:initial.deductionInvID,deductionCashMoveId:initial.deductionCashMoveId,incomeInvID:initial.incomeInvID,receiptDate:initial.receiptDate,receiptTime:initial.receiptTime,
      });
      expect(initial.receiptDate).toBe('2026-12-21');
      expect(typeof initial.receiptTime).toBe('string');
      expect((await POST(req(key,26))).status).toBe(409);
      expect(await counts()).toEqual({cash:2,debit:1,advances:0,links:1,legs:2,settlementCategory:1});
      vi.stubEnv('TREASURY_DEDUCTION_OFFSET_CAPTURE_ENABLED','false');
      expect((await POST(req('ignored-with-flag-off'))).status).toBe(201);
      expect(await counts()).toEqual({cash:4,debit:2,advances:0,links:1,legs:2,settlementCategory:1});
    } finally {
      scope.pool=null;
      vi.unstubAllEnvs();
      await pool.close();
    }
  },45000);
});
