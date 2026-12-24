import { NextRequest,NextResponse } from 'next/server';
import { getPool,sql } from '@/lib/db';
import type { Transaction } from 'mssql';
import { requirePageAccess,isAuthResult,requireTenantSession } from '@/lib/api-auth';
import { loadAndAuthorizeFinancialMutation } from '@/lib/branch';
import { lockOperationalWrite } from '@/lib/branch/operationalGates';
import { assertInvoiceOwnershipUnchanged } from '@/lib/sales/transferInvoiceBranch';
import { proveInvoiceCorrection,InvoiceCorrectionError } from '@/lib/sales/invoiceCorrectionGuard';
import { readInvoiceVersion,versionToken } from '@/lib/sales/invoiceVersionedReissue';
import { isPosPortEnabled,getSaleSnapshot } from '@/apps/pos/public';
import { getInvoiceSnapshot } from '@/lib/actions/invoiceActions';

export async function GET(_req:NextRequest,{params}:{params:Promise<{id:string}>}){
 const headers={'Cache-Control':'private, no-store'};
 const denied=()=>NextResponse.json({error:'الفاتورة غير موجودة في الفرع الحالي'},{status:404,headers});
 let tx:Transaction|null=null;
 try{
   const auth=await requirePageAccess('/income/pos');if(!isAuthResult(auth))return auth;
   const session=await requireTenantSession();if(session instanceof NextResponse)return session;
   if(session.UserID!==auth.userId||String(session.TenantId).toLowerCase()!==auth.tenantId.toLowerCase()||session.ActiveBranchID!==auth.activeBranchId)return denied();
   const id=Number((await params).id);
   if(!Number.isSafeInteger(id)||id<=0)return denied();
   const loaded=await loadAndAuthorizeFinancialMutation(session.UserID,{kind:'invoice',id,invType:'مبيعات'},{});
   if(!loaded.ok)return loaded.response;
   const ownership=loaded.ownership;
   if(ownership.branchId!==auth.activeBranchId||!ownership.businessDayId||!ownership.shiftMoveId)return denied();
   const pool=await getPool();tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   await lockOperationalWrite(tx,{branchId:ownership.branchId,businessDayId:ownership.businessDayId,shiftSessionId:ownership.shiftMoveId,requireShift:true});
   await assertInvoiceOwnershipUnchanged(tx,id,ownership);
   const snapshot=isPosPortEnabled()?await getSaleSnapshot(tx,id):await getInvoiceSnapshot(tx,id);
   if(!snapshot)throw new InvoiceCorrectionError('أصل الفاتورة غير موجود');
   const proof=await proveInvoiceCorrection(tx,{tenantId:auth.tenantId,invoiceId:id,ownership,action:'edit',body:{
     clientId:snapshot.header.ClientID,dis:snapshot.header.Dis,disVal:snapshot.header.DisVal,
     items:snapshot.details.map(i=>({proId:i.ProID,empId:i.EmpID,sPrice:i.SPrice,qty:i.Qty,dis:i.Dis,disVal:i.DisVal,bonus:i.Bonus})),
     paymentAllocations:snapshot.payments.map(p=>({paymentMethodId:p.PaymentMethodID,amount:p.PayValue})),
   }});
   if(proof.cashTotal<=0||proof.cashTotal!==proof.total)throw new InvoiceCorrectionError('إعادة الإصدار بنفس المال تحتاج تحصيلًا كاملاً مثبتًا');
   const state=await readInvoiceVersion(tx,{tenantId:auth.tenantId,branchId:ownership.branchId,invoiceId:id});
   const token=versionToken(snapshot as unknown as Record<string,unknown>,state);
   await tx.commit();tx=null;
   return NextResponse.json({...snapshot.header,items:snapshot.details,paymentAllocations:snapshot.payments,revisionToken:token,revisionBefore:state.revision,revisionAfter:state.revision+1},{headers});
 }catch(error){
   if(tx)await tx.rollback().catch(()=>{});
   return NextResponse.json({error:error instanceof InvoiceCorrectionError?error.message:'تعذر إثبات نسخة الفاتورة؛ لم يتم تعديل أي بيانات'},{status:409,headers});
 }
}
