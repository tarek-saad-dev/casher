import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import sql from 'mssql';
import { companyCashMovePredicate } from '@/lib/reports/companyInvoiceScope';
import { applyInternalPaymentTransferSql, isInternalPaymentTransferSql, unverifiedInternalTransferCandidateSql } from '@/lib/treasury/internalPaymentTransferSql';
import { primeCashMoveReversalColumnsCache } from '@/lib/treasury/liveCashMoveSql';
import { findMatchingTransferReplay, postTransferPair } from '@/apps/treasury/internal/postTransferPair';
import { postMoneyMovement } from '@/apps/treasury/internal/postMovement';
import { reverseMoneyMovement, reverseMoneyMovementByCashMoveId } from '@/apps/treasury/internal/reverseMovement';
import { updateIncome, deleteIncome } from '@/lib/actions/incomeActions';
import { updateExpense, updateExpenseCategory, deleteExpense } from '@/lib/actions/expenseActions';
import { LINKED_TRANSFER_CHANGE_ERROR } from '@/apps/treasury/internal/assertSingleMovementCanChange';

const cents = (n: unknown) => Math.round(Number(n) * 100);
async function assertStaging(request: sql.Request) {
  const { recordset } = await request.query('SELECT DB_NAME() db, SUSER_SNAME() login');
  if (recordset[0]?.db !== 'last132_agent' || String(recordset[0]?.login).toLowerCase() !== 'drvo_agent') {
    throw Error('Refusing non-staging SQL identity');
  }
}

describe.runIf(process.env.INTERNAL_TRANSFER_STAGING === '1')('specific staging transfer acceptance', () => {
  it('posts a synthetic 100 EGP pair in a rollback transaction, validates replay and report exclusion', async () => {
    const password = process.env.DRVO_STAGING_DB_PASSWORD;
    if (!password) throw Error('Missing dedicated staging credential');
    const pool = await new sql.ConnectionPool({
      server: '127.0.0.1', port: 14330, database: 'last132_agent', user: 'drvo_agent', password,
      options: { encrypt: false, trustServerCertificate: true }, requestTimeout: 45000, connectionTimeout: 15000,
    }).connect();
    try {
      await assertStaging(pool.request());
      await primeCashMoveReversalColumnsCache(pool);
      const sample = (await pool.request().query(`
        SELECT TOP (1) d.ID AS DayId, d.BranchID AS BranchId, CONVERT(char(10), d.NewDay,23) AS DateText,
          loc.TenantId, card.PaymentID AS FromId, cash.PaymentID AS ToId,
          cIncome.ExpINID AS IncomeCat, cExpense.ExpINID AS ExpenseCat
        FROM dbo.TblNewDay d
        JOIN dbo.Location loc ON loc.LegacyBranchId = d.BranchID AND loc.Status = N'active'
        JOIN dbo.Tenant t ON t.TenantId = loc.TenantId AND t.Status = N'active'
        CROSS APPLY (SELECT TOP (1) PaymentID FROM dbo.TblPaymentMethods p WHERE p.TenantId = loc.TenantId
          ORDER BY CASE WHEN p.PaymentMethod LIKE N'%فيزا%' OR p.PaymentMethod LIKE N'%كارت%' THEN 0 ELSE 1 END, PaymentID) card
        CROSS APPLY (SELECT TOP (1) PaymentID FROM dbo.TblPaymentMethods p
          WHERE p.TenantId = loc.TenantId AND p.PaymentID <> card.PaymentID
          ORDER BY CASE WHEN p.PaymentMethod LIKE N'%نقد%' OR p.PaymentMethod LIKE N'%كاش%' THEN 0 ELSE 1 END, PaymentID) cash
        CROSS APPLY (SELECT TOP (1) ExpINID FROM dbo.TblExpINCat c WHERE c.TenantId = loc.TenantId AND c.ExpINType = N'ايرادات' ORDER BY ExpINID) cIncome
        CROSS APPLY (SELECT TOP (1) ExpINID FROM dbo.TblExpINCat c WHERE c.TenantId = loc.TenantId AND c.ExpINType = N'مصروفات' ORDER BY ExpINID) cExpense
        WHERE d.NewDay >= CONVERT(date,'20261201',112) AND d.NewDay <= CONVERT(date,GETUTCDATE())
        ORDER BY d.NewDay DESC, d.ID DESC
      `)).recordset[0];
      if (!sample) throw Error('No suitable non-production fixture branch and two payment methods');
      const tenantId = String(sample.TenantId);
      const ref = `treasury.transfer:${sample.BranchId}:staging-fixture:${randomUUID()}`;
      const actor = { actorType:'service' as const, actorId:'staging-621',tenantId,membershipId:null,viewLocationId:null };
      const input = {
        tenantId, locationId:Number(sample.BranchId), businessDayId:Number(sample.DayId),
        businessDate:String(sample.DateText), shiftInstanceId:null, amount:100, sourceRef:ref, transferGroupKey:ref,
        fromPaymentMethodId:Number(sample.FromId), toPaymentMethodId:Number(sample.ToId),
        expenseCategoryId:Number(sample.ExpenseCat), incomeCategoryId:Number(sample.IncomeCat),
        expenseNotes:'staging transfer fixture - out', incomeNotes:'staging transfer fixture - in',
      };
      const tx = new sql.Transaction(pool);
      await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      const fixtureIds: number[] = [];
      try {
        await assertStaging(new sql.Request(tx));
        const pair = await postTransferPair(tx,actor,input);
        fixtureIds.push(pair.expenseCashMoveId,pair.incomeCashMoveId);
        expect(await findMatchingTransferReplay(tx,input)).toEqual({...pair,idempotentReplay:true});
        await expect(findMatchingTransferReplay(tx,{...input,amount:99})).rejects.toThrow(/fingerprint/);
        const again = await postTransferPair(tx,actor,input);
        expect(again).toEqual({...pair,idempotentReplay:true});

        const byUser = { tenantId, userId:1 };
        // No normal income/expense editing, deletion or reversal may touch either side.
        await expect(updateIncome(tx,pair.incomeCashMoveId,{
          invDate:input.businessDate, expInId:input.incomeCategoryId, amount:99, paymentMethodId:input.fromPaymentMethodId,
        },input.locationId)).rejects.toThrow(LINKED_TRANSFER_CHANGE_ERROR);
        await expect(updateExpense(tx,pair.expenseCashMoveId,{
          expINID:input.expenseCategoryId, grandTotal:99, paymentMethodId:input.toPaymentMethodId, editedByUserName:'staging-621', editedByUserId:1,
        },input.locationId)).rejects.toThrow(LINKED_TRANSFER_CHANGE_ERROR);
        await expect(updateExpenseCategory(tx,pair.expenseCashMoveId,input.expenseCategoryId,input.locationId)).rejects.toThrow(LINKED_TRANSFER_CHANGE_ERROR);
        await expect(deleteIncome(tx,pair.incomeCashMoveId,input.locationId,byUser)).rejects.toMatchObject({ statusCode:409, message:LINKED_TRANSFER_CHANGE_ERROR });
        await expect(deleteExpense(tx,pair.expenseCashMoveId,input.locationId,byUser)).rejects.toThrow(LINKED_TRANSFER_CHANGE_ERROR);
        await expect(reverseMoneyMovement(tx,actor,{
          tenantId, originalIdempotencyKey:ref+':out', idempotencyKey:ref+':reverse-out', reason:'delete',
        })).rejects.toThrow(LINKED_TRANSFER_CHANGE_ERROR);
        await expect(reverseMoneyMovementByCashMoveId(tx,actor,{
          tenantId, cashMoveId:pair.incomeCashMoveId, idempotencyKey:ref+':reverse-in', reason:'delete',
        })).rejects.toThrow(LINKED_TRANSFER_CHANGE_ERROR);

        const common = { tenantId, locationId:input.locationId, businessDayId:input.businessDayId,
          businessDate:input.businessDate, shiftInstanceId:null, paymentMethodId:input.toPaymentMethodId };
        const fee = await postMoneyMovement(tx,actor,{...common, amount:5,direction:'out',reason:'expense',categoryId:input.expenseCategoryId,sourceRef:ref+':fee',idempotencyKey:ref+':fee' });
        const ordinary = await postMoneyMovement(tx,actor,{...common, amount:200,direction:'in',reason:'income',categoryId:input.incomeCategoryId,sourceRef:ref+':income',idempotencyKey:ref+':income' });
        fixtureIds.push(fee,ordinary);
        const read = await new sql.Request(tx).input('outId',sql.Int,fixtureIds[0]).input('inId',sql.Int,fixtureIds[1])
          .input('fee',sql.Int,fee).input('ordinary',sql.Int,ordinary).input('group',sql.NVarChar(256),ref)
          .query(`
            SELECT COUNT(*) AS PairRows FROM dbo.TreasuryMovementRegistry WHERE TransferGroupKey = @group;
            SELECT cm.ID, cm.inOut, cm.PaymentMethodID, cm.GrandTolal,
              internalTransfer.PeerCashMoveId
            FROM dbo.TblCashMove cm
            ${applyInternalPaymentTransferSql()}
            WHERE cm.ID IN (@outId,@inId);
            SELECT cm.ID FROM dbo.TblCashMove cm
            WHERE cm.ID IN (@outId,@inId,@fee,@ordinary) AND ${companyCashMovePredicate()};
            SELECT COUNT(*) AS ReversalCount FROM dbo.TblCashMove WHERE ReversalOfCashMoveId IN (@outId,@inId);
          `);
        const sets = read.recordsets as unknown as [Array<{PairRows:number}>,
          Array<{ID:number;inOut:string;PaymentMethodID:number;GrandTolal:number;PeerCashMoveId:number}>,
          Array<{ID:number}>, Array<{ReversalCount:number}>];
        const [registry, both, company, reversals] = sets;
        expect(reversals[0].ReversalCount === 0).toBe(true);
        expect(registry[0].PairRows === 2 && both.length === 2).toBe(true);
        expect(both.some(row => row.ID === fixtureIds[0] && row.PeerCashMoveId === fixtureIds[1]
          && row.inOut === 'out' && row.PaymentMethodID === input.fromPaymentMethodId && cents(row.GrandTolal) === 10000)).toBe(true);
        expect(both.some(row => row.ID === fixtureIds[1] && row.PeerCashMoveId === fixtureIds[0]
          && row.inOut === 'in' && row.PaymentMethodID === input.toPaymentMethodId && cents(row.GrandTolal) === 10000)).toBe(true);
        expect(both.reduce((total,row) => total + (row.inOut === 'in' ? 1 : -1)*cents(row.GrandTolal),0) === 0).toBe(true);
        expect(company.length === 2 && company.every(row => row.ID === fee || row.ID === ordinary)).toBe(true);
      } finally { await tx.rollback(); }
      const cleanup = await pool.request().input('group',sql.NVarChar(256),ref)
        .input('outId',sql.Int,fixtureIds[0]).input('inId',sql.Int,fixtureIds[1])
        .input('fee',sql.Int,fixtureIds[2]).input('ordinary',sql.Int,fixtureIds[3])
        .query(`
          SELECT (SELECT COUNT(*) FROM dbo.TreasuryMovementRegistry WHERE TransferGroupKey = @group)
               + (SELECT COUNT(*) FROM dbo.TblCashMove WHERE ID IN (@outId,@inId,@fee,@ordinary)) AS remaining;
        `);
      expect(cleanup.recordset[0].remaining === 0).toBe(true);

      const december = await pool.request().query(`
        SELECT COUNT(DISTINCT cm.BranchID) AS stagedBranches,
               COALESCE(SUM(CASE WHEN e.proven = 1 THEN 1 ELSE 0 END),0) AS provenLegs,
               COALESCE(SUM(CASE WHEN e.proven = 0 THEN 1 ELSE 0 END),0) AS requiresReview
        FROM dbo.TblCashMove cm
        CROSS APPLY (SELECT CASE WHEN ${isInternalPaymentTransferSql()} THEN 1 ELSE 0 END AS proven) e
        WHERE cm.invDate >= CONVERT(date,'20261201',112) AND cm.invDate < CONVERT(date,'20270101',112)
          AND (e.proven = 1 OR ${unverifiedInternalTransferCandidateSql()});
      `);
      const result = december.recordset[0];
      console.log('Staging only: transfer pair, no duplicate, single-leg mutations blocked, fee/revenue preserved, and rollback PASS. Historical candidates found:', Number(result.stagedBranches)>0, 'unpaired candidates found:', Number(result.requiresReview)>0);
    } finally { await pool.close(); }
  },120000);
});
