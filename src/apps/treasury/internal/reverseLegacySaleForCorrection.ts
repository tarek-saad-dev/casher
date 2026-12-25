import 'server-only';
import { createHash } from 'node:crypto';
import type { Transaction } from 'mssql';
import { sql } from '@/lib/db';
import { assertSingleMovementCanChange } from './assertSingleMovementCanChange';
import { insertCashMoveRow } from './cashMoveInsert';
import { insertRegistryRow } from './idempotencyStore';

/** Legacy refund only when the exact original single sale receipt is proven and locked.
 * Never invent a missing original registry key. Preserve the actual original row and
 * use the same Treasury negative same-direction posting convention.
 */
export async function reverseLegacySaleForCorrection(tx:Transaction,args:{
  tenantId:string;branchId:number;businessDayId:number;shiftMoveId:number;invoiceId:number;cashMoveId:number;
  /** Same-day open shift that records the refund when the sale's own shift is closed. */
  reversalShiftMoveId?:number;
}):Promise<number>{
  await assertSingleMovementCanChange(tx,args.cashMoveId);
  const req=()=>new sql.Request(tx).input('tenant',sql.UniqueIdentifier,args.tenantId)
    .input('branch',sql.Int,args.branchId).input('day',sql.Int,args.businessDayId)
    .input('shift',sql.Int,args.shiftMoveId).input('invoice',sql.Int,args.invoiceId).input('cash',sql.Int,args.cashMoveId);
  const r=await req().query(`
    SELECT c.ID,c.GrandTolal,c.PaymentMethodID,CONVERT(char(10),c.invDate,23) AS invDate
    FROM dbo.TblCashMove c WITH (UPDLOCK,HOLDLOCK)
    WHERE c.ID=@cash AND c.invID=@invoice AND c.invType=N'مبيعات' AND c.BranchID=@branch
      AND c.BusinessDayID=@day AND c.ShiftMoveID=@shift AND c.inOut=N'in' AND c.GrandTolal>0
      AND ISNULL(c.IsReversed,0)=0 AND c.ReversalOfCashMoveId IS NULL
      AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove other WHERE other.ReversalOfCashMoveId=c.ID)
      AND NOT EXISTS(SELECT 1 FROM dbo.TreasuryMovementRegistry r WITH (UPDLOCK,HOLDLOCK) WHERE r.CashMoveId=c.ID)
      AND EXISTS(SELECT 1 FROM dbo.Location l WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND l.Status=N'active')
  `);
  if(r.recordset.length!==1)throw new Error('تعذر إثبات أصل تحصيل الفاتورة');
  const original=r.recordset[0],sourceRef='pos-correction-refund:'+args.invoiceId;
  const key=sourceRef+':'+args.cashMoveId;
  const amount=Number(original.GrandTolal);
  const reversalId=await insertCashMoveRow(tx,{
    tenantId:args.tenantId,locationId:args.branchId,businessDayId:args.businessDayId,shiftInstanceId:args.reversalShiftMoveId??args.shiftMoveId,
    businessDate:original.invDate,amount,direction:'in',reason:'sale_correction_refund',
    sourceRef,paymentMethodId:Number(original.PaymentMethodID),idempotencyKey:key,
    notes:'عكس تحصيل فاتورة مبيعات',invType:'income',reversalOfCashMoveId:args.cashMoveId,negateAmount:true,
  });
  const updated=await req().query(`UPDATE dbo.TblCashMove SET IsReversed=1 WHERE ID=@cash AND BranchID=@branch
    AND invID=@invoice AND invType=N'مبيعات' AND ISNULL(IsReversed,0)=0`);
  if(updated.rowsAffected[0]!==1)throw new Error('تغير أصل التحصيل أثناء الرد');
  await insertRegistryRow(tx,{tenantId:args.tenantId,idempotencyKey:key,
    fingerprint:createHash('sha256').update(JSON.stringify({ ...args,amount,paymentMethodId:original.PaymentMethodID })).digest('hex'),
    kind:'reverse',cashMoveId:reversalId,originalIdempotencyKey:null,sourceRef});
  return reversalId;
}
