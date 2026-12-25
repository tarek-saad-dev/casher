import 'server-only';
import {createHash} from 'node:crypto';
import type {Transaction} from 'mssql';
import {sql,getPool} from '@/lib/db';
export const HISTORICAL_PRODUCT_PAYOUTS=[{documentId:511550,expectedMinor:10000},{documentId:511551,expectedMinor:15000}] as const;
const date='2026-12-20',start='2026-12-01';
type Scope={tenantId:string;branchId:number};
type Row=Record<string,unknown>;
const int=(v:unknown)=>{
 const n=Number(v);return Number.isSafeInteger(n)&&n>0&&n<=2147483647?n:null;
};
const money=(v:unknown)=>{
 const n=Number(v);return v!==null&&v!==undefined&&Number.isSafeInteger(n)&&n>=0?n:null;
};
export const historicalProductPayoutSql=`
SELECT TOP(10) cm.ID AS cashMoveId,cm.invID AS documentId,CONVERT(bigint,cm.GrandTolal*100) AS amountMinor,cm.PaymentMethodID,
  CONVERT(nvarchar(10),cm.invDate,23) AS movementDate,
  emp.EmpID AS directEmployeeId,
  CASE WHEN ISNULL(cm.EmpID,0)>0 AND emp.EmpID IS NULL THEN 1 ELSE 0 END AS directIdentityConflict,
  CASE WHEN maps.employeeCount=1 THEN maps.employeeId END AS mappedEmployeeId,
  CASE WHEN ISNULL(cm.Notes,N'') LIKE N'%محمد%شعبان%' THEN 1 ELSE 0 END AS noteCandidate,
  links.linkCount,links.debitMinor,links.linkEmployeeId
FROM dbo.TblCashMove cm
JOIN dbo.TblExpINCat cat ON cat.ExpINID=cm.ExpINID AND cat.TenantId=@tenant AND cat.ExpINType=N'مصروفات'
JOIN dbo.TblPaymentMethods pm ON pm.PaymentID=cm.PaymentMethodID AND pm.TenantId=@tenant
LEFT JOIN dbo.TblEmp emp ON emp.EmpID=cm.EmpID AND emp.TenantId=@tenant
OUTER APPLY(
 SELECT COUNT(DISTINCT e.EmpID) AS employeeCount,MIN(e.EmpID) AS employeeId
 FROM dbo.TblExpCatEmpMap m JOIN dbo.TblEmp e ON e.EmpID=m.EmpID AND e.TenantId=@tenant
 WHERE m.ExpINID=cm.ExpINID AND m.IsActive=1 AND m.TxnKind=N'advance'
) maps
OUTER APPLY(
 SELECT COUNT_BIG(*) AS linkCount,SUM(CASE WHEN e.EmpID IS NOT NULL AND l.EntryDirection=N'debit' AND l.RefType=N'TblCashMove' AND l.RefID=l.CashMoveID
    AND l.EntryReason IN(N'advance',N'payout') THEN CONVERT(bigint,l.Amount*100) END) AS debitMinor,
    MIN(CASE WHEN e.EmpID IS NOT NULL AND l.EntryDirection=N'debit' AND l.RefType=N'TblCashMove' AND l.RefID=l.CashMoveID THEN l.EmpID END) AS linkEmployeeId
 FROM dbo.TblEmpLedgerEntry l
 LEFT JOIN dbo.TblEmp e ON e.EmpID=l.EmpID AND e.TenantId=@tenant
 WHERE l.CashMoveID=cm.ID AND l.BranchID=@branch AND l.IsVoided=0
) links
WHERE cm.BranchID=@branch AND cm.invType=N'مصروفات' AND cm.inOut=N'out'
  AND CONVERT(date,cm.invDate)=@payoutDate AND ISNULL(cm.IsReversed,0)=0 AND cm.ReversalOfCashMoveId IS NULL
  AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove r WHERE r.ReversalOfCashMoveId=cm.ID)
  AND ((cm.invID=511550 AND cm.GrandTolal=100) OR (cm.invID=511551 AND cm.GrandTolal=150))
  AND (SELECT COUNT_BIG(*) FROM dbo.Location WHERE LegacyBranchId=@branch)=1
  AND EXISTS(SELECT 1 FROM dbo.Location l JOIN dbo.Tenant t ON t.TenantId=l.TenantId
   JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
   WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND l.BranchCode=N'GLEEM' AND l.Status=N'active'
    AND b.BranchCode=N'GLEEM' AND b.IsActive=1 AND t.Code=N'CASHER_BOOT' AND t.Status=N'active')
ORDER BY cm.invID,cm.ID;
-- Exact-value candidate invoices are review hints only, never a seller or payout link.
;WITH candidates AS (
 SELECT h.invID AS invoiceId,h.invType AS invoiceType,CONVERT(nvarchar(10),h.invDate,23) AS invoiceDate,
  CONVERT(bigint,h.GrandTotal*100) AS netMinor,ROW_NUMBER() OVER(PARTITION BY h.GrandTotal ORDER BY h.invDate,h.invType,h.invID) AS ordinal
 FROM dbo.TblinvServHead h
 WHERE h.BranchID=@branch AND h.invType IN(N'مبيعات',N'مبيعات بالكارت') AND h.invDate>=@startDate AND h.invDate<DATEADD(day,1,@payoutDate)
 AND h.GrandTotal IN(500,750)
 AND (SELECT COUNT_BIG(*) FROM dbo.TblinvServHead p WHERE p.invID=h.invID AND p.invType=h.invType)=1
 AND EXISTS(SELECT 1 FROM dbo.TblinvServDetail d WHERE d.invID=h.invID AND d.invType=h.invType)
 AND NOT EXISTS(SELECT 1 FROM dbo.TblinvServDetail d WHERE d.invID=h.invID AND d.invType=h.invType AND ISNULL(d.ProType,N'') NOT IN(N'pro',N'product'))
 AND (SELECT COUNT_BIG(*) FROM dbo.Location WHERE LegacyBranchId=@branch)=1
 AND EXISTS(SELECT 1 FROM dbo.Location l JOIN dbo.Tenant t ON t.TenantId=l.TenantId
   JOIN dbo.TblBranch b ON b.BranchID=l.LegacyBranchId
   WHERE l.LegacyBranchId=@branch AND l.TenantId=@tenant AND l.BranchCode=N'GLEEM' AND l.Status=N'active'
    AND b.BranchCode=N'GLEEM' AND b.IsActive=1 AND t.Code=N'CASHER_BOOT' AND t.Status=N'active')
)
SELECT * FROM candidates WHERE ordinal<=51 ORDER BY netMinor,ordinal;
`;
export function projectHistoricalProductPayoutPreview(scope:Scope,sources:readonly Row[],candidateRows:readonly Row[]){
 const movements=HISTORICAL_PRODUCT_PAYOUTS.map(doc=>{
  const candidates=candidateRows.filter(r=>money(r.netMinor)===doc.expectedMinor*5);
  const matched=sources.filter(r=>Number(r.documentId)===doc.documentId);
  const row=matched.length===1?matched[0]:null;
  const exact=Boolean(row&&int(row.cashMoveId)&&int(row.PaymentMethodID)&&money(row.amountMinor)===doc.expectedMinor&&row.movementDate===date);
  const direct=row&&int(row.directEmployeeId),mapped=row&&int(row.mappedEmployeeId);
  const identityConflict=Number(row?.directIdentityConflict)===1||(direct!==null&&mapped!==null&&direct!==mapped);
  const recipient=exact&&!identityConflict?(direct??mapped):null;
  const ledgerCount=exact?money(row?.linkCount):null;
  return {
   ...doc,sourceStatus:exact?'verified':'review',cashMoveId:exact?int(row?.cashMoveId):null,paymentMethodId:exact?int(row?.PaymentMethodID):null,movementDate:exact?date:null,
   recipientEmployeeId:recipient,recipientConflict:identityConflict,noteCandidateOnly:exact&&Number(row?.noteCandidate)===1,
   ledgerLinkCount:ledgerCount,linkedDebitMinor:exact&&recipient!==null&&ledgerCount===1&&money(row?.debitMinor)===doc.expectedMinor&&int(row?.linkEmployeeId)===recipient?doc.expectedMinor:null,
   candidatesTruncated:candidates.length>50,candidates:candidates.slice(0,50).flatMap(r=>{
     const invoiceId=int(r.invoiceId),invoiceType=String(r.invoiceType),invoiceDate=String(r.invoiceDate);
     if(!invoiceId||!['مبيعات','مبيعات بالكارت'].includes(invoiceType)||!/^2026-12-(0[1-9]|1[0-9]|20)$/.test(invoiceDate))return[];
     return[{invoiceId,invoiceType,invoiceDate,netMinor:doc.expectedMinor*5,linkStatus:'candidate_only' as const}];
   }),
   correctionStatus:'review_only' as const,
  };
 });
 const data={tenantId:scope.tenantId.toLowerCase(),branchId:scope.branchId,reviewDate:date,movements};
 const fingerprint=createHash('sha256').update(JSON.stringify(data)).digest('hex');
 return {...data,fingerprint,applyEnabled:false as const,disclaimer:'المستندات مؤكدة كتارجت منتجات من المالك؛ رقم الفاتورة والمستفيد والقيد لا يُستنتجون من المبلغ أو الملاحظات وحدها.'};
}
export async function readHistoricalProductPayoutPreviewFromTransaction(tx:Transaction,scope:Scope){
 const result=await new sql.Request(tx).input('tenant',sql.UniqueIdentifier,scope.tenantId).input('branch',sql.Int,scope.branchId)
  .input('payoutDate',sql.Date,date).input('startDate',sql.Date,start).query(historicalProductPayoutSql);
 const sets=result.recordsets as unknown as Row[][];
 return projectHistoricalProductPayoutPreview(scope,sets[0]??[],sets[1]??[]);
}
export async function previewHistoricalProductPayouts(scope:Scope){
 const db=await getPool(),tx=new sql.Transaction(db);
 await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{const result=await readHistoricalProductPayoutPreviewFromTransaction(tx,scope);await tx.commit();return result;}
 catch(error){try{await tx.rollback();}catch{}throw error;}
}
