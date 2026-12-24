import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { isActiveBranchContext, requireActiveBranchContext } from '@/lib/branch';
import { listUserValidBranchAccess } from '@/lib/branch/repository';
import { getPool, sql } from '@/lib/db';
import { canReadInvoiceCorrectionAudit, correctionAuditUtcBounds, invoiceCorrectionAuditSql, invoiceCorrectionAuditWithReplacementSql, invoiceCorrectionRisk } from '@/lib/treasury/invoiceCorrectionAudit';
import { tenantIdForBranchContext } from '@/platform/masterData/tenantScope';

type CorrectionAuditRow = {
  eventId: string; invoiceId: number; invoiceType: string; recordedCount: number|string; originalBranchId:number; originalBusinessDayId:number|null; originalShiftId:number|null;
  occurredAt:string; disposition:string; reasonCode:string|null; actorDisplayName:string|null;
  beforeTotal:number|null; afterTotal:number|null; reversalVerified:boolean; originalCashTotal:number; resultCashTotal:number;
  replacementInvoiceId?:number|null; replacementVerified?:boolean;
  versionBefore?:number|null;versionAfter?:number|null;versionKnown?:boolean;sameReceiptVerified?:boolean;versionLedgerStable?:boolean;versionNoMutation?:boolean;
};
const reply = (body: object, status=200) => NextResponse.json(body, { status, headers: {
  'Cache-Control': 'private, no-store', Vary:'Cookie',
} });
const denied = () => reply({status:'denied'},403);
export async function GET(request: NextRequest) {
  try {
    const access = await requirePageAccess('/treasury/daily');
    if (!isAuthResult(access) || !canReadInvoiceCorrectionAudit(access)) return denied();
    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch) || !branch.canViewReports || access.activeBranchId !== branch.branchId ||
        !(await listUserValidBranchAccess(access.userId)).some(g => g.branchId===branch.branchId && g.canViewReports)) return denied();
    const q = request.nextUrl.searchParams;
    if ([...q.keys()].some(k => !['day','expectedBranchId'].includes(k) || q.getAll(k).length!==1)
        || q.get('expectedBranchId')!==String(branch.branchId)) return denied();
    const day=q.get('day');
    const bounds=day ? correctionAuditUtcBounds(day) : null;
    if (!bounds) return reply({status:'invalid-day'},400);
    const pool=await getPool();
    const tenant=await tenantIdForBranchContext(branch,pool);
    if (!access.tenantId || tenant.toLowerCase()!==access.tenantId.toLowerCase()) return denied();
    const schema=await pool.request().query("SELECT OBJECT_ID(N'dbo.TblInvoiceCorrectionEvent',N'U') AS id, OBJECT_ID(N'dbo.TblInvoiceCorrectionReplacement',N'U') AS replacementId;");
    if (!schema.recordset[0]?.id) return reply({status:'unavailable'});
    const replacementsAvailable=Boolean(schema.recordset[0]?.replacementId);
    const rows=await pool.request().input('branchId',sql.Int,branch.branchId).input('tenantId',sql.UniqueIdentifier,tenant)
      .input('fromUtc',sql.DateTime2,bounds.from).input('toUtc',sql.DateTime2,bounds.to).query<CorrectionAuditRow>(replacementsAvailable ? invoiceCorrectionAuditWithReplacementSql : invoiceCorrectionAuditSql);
    const recordedCount = Number(rows.recordset[0]?.recordedCount ?? 0);
    if (!Number.isSafeInteger(recordedCount) || recordedCount < rows.recordset.length) return reply({status:'unavailable'},503);
    return reply({status:'available',date:day,branchId:branch.branchId,recordedCount,truncated:recordedCount>200,
      coverage:{kind:'recorded-events-only',invoiceTypes:['مبيعات'],allInvoiceTypesCovered:false,historyBeforeWriterActivationCovered:false},
      replacementLinksAvailable:replacementsAvailable, rows:rows.recordset.slice(0,200).map((r: CorrectionAuditRow)=>({
        eventId:r.eventId, invoiceId:r.invoiceId, invoiceType:r.invoiceType, risk:invoiceCorrectionRisk(r), originalBranchId:r.originalBranchId,
        originalBusinessDayId:r.originalBusinessDayId, originalShiftId:r.originalShiftId,
        occurredAt:r.occurredAt, disposition:r.disposition, reasonCode:r.reasonCode, replacementInvoiceId:r.replacementInvoiceId ?? null,
        replacementVerified:r.replacementVerified === true,
        ...(r.disposition==='reissue'?{versionBefore:r.versionBefore??null,versionAfter:r.versionAfter??null,versionLedgerStable:r.versionLedgerStable===true,versionNoMutation:r.versionNoMutation===true}:{}),
        replacementEligible:replacementsAvailable && r.replacementInvoiceId==null && r.disposition==='refund' &&
          r.reversalVerified===true && r.resultCashTotal===0 && Number(r.originalCashTotal)>0,
        actorDisplayName:r.actorDisplayName, beforeTotal:r.beforeTotal, afterTotal:r.afterTotal,
      }))});
  } catch { return reply({status:'unavailable'},503); }
}
