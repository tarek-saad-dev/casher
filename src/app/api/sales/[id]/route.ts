import { accountProductTargetCorrection,registerProductCorrectionMutation } from '@/lib/services/productTargetCorrectionService';
import { denyEditOfStagingClaimedSale, reverseStagingClaimBeforeSaleDeletion, assertNoCutClubInternalPayment, getStagingClaimAuditSnapshot } from '@/lib/cut-club/stagingInvoiceClaim';
import { assertReferralInvoiceNotMutated } from '@/lib/referrals/referralInvoiceMutationGuard';
import { getReferralRefundAuditSnapshot, reverseReferralInvoiceOnFullRefund } from '@/lib/referrals/referralInvoiceRefund.service';
import { guardDecemberInvoiceMutation } from '@/lib/campaigns/december-exam/stagingInvoiceReferral';
import { NextRequest, NextResponse } from "next/server";
import { getPool, sql } from "@/lib/db";
import { executeAuditedAction, isAuditedActionError } from '@/lib/sensitiveActionAudit';
import { queueReferralTreeSync } from '@/lib/referrals/tree/treeEngine';
import type { InvoiceItemInput } from '@/lib/actions/invoiceActions';
import { parseGroomPackageMetadataNote } from '@/lib/booking/groomPackageBooking';
import { loadPackageDisplayInfo } from '@/lib/catalog/packageDisplayInfo';
import type { PackageReceiptDisplay } from '@/lib/pos/groomPackageCart';
import {
  deleteSale,
  getSaleSnapshot,
  isPosPortEnabled,
  updateSale,
} from '@/apps/pos/public';
import {
  deleteInvoice,
  getInvoiceSnapshot,
  updateInvoice,
} from '@/lib/actions/invoiceActions';
import {
  assertActiveBranchOwns,
  financialNotFoundResponse,
  isActiveBranchContext,
  loadAndAuthorizeFinancialMutation,
  loadInvoiceOwnership,
  requireActiveBranchContext,
} from '@/lib/branch';
import { requireTenantSession,requirePageAccess,isAuthResult } from '@/lib/api-auth';
import { createVersionIntent,findVersionReplay,readInvoiceVersion,versionToken,isExactReissuePayload,proveVersionedReissue,type VersionState,type VersionEvidence } from '@/lib/sales/invoiceVersionedReissue';
import { proveInvoiceCorrection, InvoiceCorrectionError,type CorrectionProof } from '@/lib/sales/invoiceCorrectionGuard';
import { recordInvoiceCorrectionEvent } from '@/lib/sales/invoiceCorrectionEvent';
import { buildPosPortsForStaffUser } from '@/lib/posComposition';
import { removeSaleCashMove, reverseLegacySaleForCorrection, postSaleCorrectionDifference, reverseSaleCorrectionDifferences } from '@/apps/treasury/public';

// GET /api/sales/[id] — Get sale by invID for printing
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const invID = parseInt(id);
    if (isNaN(invID)) {
      return NextResponse.json({ error: "Invalid invID" }, { status: 400 });
    }

    const branch = await requireActiveBranchContext();
    if (!isActiveBranchContext(branch)) return branch;

    // PHASE1D: never trust browser branchId — re-validate ownership server-side and
    // return a non-disclosing 404 if the invoice belongs to another branch.
    const ownership = await loadInvoiceOwnership(invID, 'مبيعات');
    if (!ownership || !assertActiveBranchOwns(branch.branchId, ownership.branchId)) {
      return financialNotFoundResponse();
    }

    const db = await getPool();

    // Fetch header
    const head = await db.request().input("invID", sql.Int, invID).query(`
        SELECT
          h.invID, h.invType, h.invDate, h.invTime,
          h.ClientID, h.SubTotal, h.Dis, h.DisVal,
          h.Tax, h.TaxVal, h.GrandTotal, h.TotalBonus,
          h.PayCash, h.PayVisa, h.PaymentMethodID,
          h.invNotes, h.Notes, h.Notes2,
          c.[Name] AS customerName,
          c.Mobile AS customerPhone
        FROM [dbo].[TblinvServHead] h
        LEFT JOIN [dbo].[TblClient] c ON h.ClientID = c.ClientID
        WHERE h.invID = @invID AND h.invType = N'مبيعات'
      `);

    if (head.recordset.length === 0) {
      return NextResponse.json(
        { error: "الفاتورة غير موجودة" },
        { status: 404 },
      );
    }

    const header = head.recordset[0];

    // Fetch details
    const details = await db.request().input("invID", sql.Int, invID).query(`
        SELECT
          d.ProID, d.EmpID, d.SPrice, d.SValue, d.SPriceAfterDis,
          d.Dis, d.DisVal, d.Qty, d.Bonus, d.Notes,
          p.ProName,
          e.EmpName
        FROM [dbo].[TblinvServDetail] d
        LEFT JOIN [dbo].[TblPro] p ON d.ProID = p.ProID
        LEFT JOIN [dbo].[TblEmp] e ON d.EmpID = e.EmpID
        WHERE d.invID = @invID AND d.invType = N'مبيعات'
      `);

    // Fetch real payment allocations for mixed-payment display/printing
    const payAllocations = await db.request().input("invID", sql.Int, invID).query(`
        SELECT
          p.PaymentMethodID,
          pm.PaymentMethod AS PaymentMethodName,
          p.PayValue
        FROM [dbo].[TblinvServPayment] p
        LEFT JOIN [dbo].[TblPaymentMethods] pm ON p.PaymentMethodID = pm.PaymentID
        WHERE p.invID = @invID AND p.invType = N'مبيعات'
          AND ISNULL(p.PayValue, 0) > 0
        ORDER BY p.ID
      `);

    const isSplitPayment = payAllocations.recordset.length > 1;

    let packageDisplay: PackageReceiptDisplay | null = null;
    const pkgNote = parseGroomPackageMetadataNote(
      [header.Notes, header.Notes2].filter(Boolean).join(' '),
    );
    if (pkgNote) {
      try {
        const info = (await loadPackageDisplayInfo([pkgNote.packageId])).get(pkgNote.packageId);
        if (info) {
          packageDisplay = { nameAr: info.nameAr, originalPrice: info.originalPrice, items: info.items };
        }
      } catch (pkgErr) {
        console.warn('[api/sales/id] package display lookup failed:', pkgErr);
      }
    }

    return NextResponse.json({
      ...header,
      items: details.recordset,
      paymentAllocations: payAllocations.recordset,
      isSplitPayment,
      packageDisplay,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[api/sales/id] GET error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// PUT /api/sales/[id] — Update existing sale invoice (executes immediately, audited)
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let confirmDetails:Record<string,unknown>|undefined;
  try {
    const { id } = await params;
    const invID = parseInt(id);
    if (isNaN(invID)) return NextResponse.json({ error: 'Invalid invID' }, { status: 400 });

    const sessionUser = await requireTenantSession();
    if (sessionUser instanceof NextResponse) return sessionUser;
    const userID = sessionUser.UserID;

    const body = await req.json();
    if(body.productSellerEmpId!==undefined)return NextResponse.json({error:'تغيير بائع المنتجات في فاتورة موجودة يحتاج تصحيحاً مستقلاً'},{status:409});
    const correctionReason = typeof body.reason === "string" ? body.reason.trim() : "";
    if(!correctionReason || correctionReason.length>500) return NextResponse.json({error:"سبب تعديل الفاتورة مطلوب (حتى 500 حرف)"},{status:400});
    if(body.cutClubVoucherCode!=null&&body.cutClubVoucherCode!=='')
      return NextResponse.json({error:'استبدال قسيمة CUT CLUB يتطلب فاتورة جديدة'},{status:409});

    const loaded = await loadAndAuthorizeFinancialMutation(
      userID,
      { kind: 'invoice', id: invID, invType: 'مبيعات' },
      body,
    );
    if (!loaded.ok) return loaded.response;
    const ownership = loaded.ownership;
    let correctionProof:CorrectionProof;
    if(body.correctionMode!=null&&body.correctionMode!=='same_money_reissue')
      return NextResponse.json({error:'نوع تصحيح غير صالح'},{status:400});
    const versionIntent=body.correctionMode==='same_money_reissue'?createVersionIntent(body):null;
    const versionScope={tenantId:String(sessionUser.TenantId),branchId:ownership.branchId,invoiceId:invID};
    let versionState:VersionState|undefined,versionResult:VersionEvidence|undefined,noMutation=false;
    if(versionIntent){
      const posAuth=await requirePageAccess('/income/pos');if(!isAuthResult(posAuth))return posAuth;
      if(posAuth.userId!==userID||posAuth.tenantId.toLowerCase()!==versionScope.tenantId.toLowerCase()||posAuth.activeBranchId!==ownership.branchId)return NextResponse.json({error:'جلسة الفرع غير صالحة'},{status:403});
      if(sessionUser.ActiveBranchID!==ownership.branchId)return NextResponse.json({error:'الفاتورة خارج الفرع الحالي'},{status:404});
      const replay=await findVersionReplay(versionScope,versionIntent,userID);
      if(replay)return NextResponse.json(replay);
    }

    if (!body.items || body.items.length === 0)
      return NextResponse.json({ error: 'يجب إضافة خدمة واحدة على الأقل' }, { status: 400 });

    {
      const { isEmployeeEligibleForBranchBookings } = await import(
        '@/lib/branch/bookingQueueOwnership'
      );
      const operationalDate = ownership.businessDate ?? new Date().toLocaleDateString('en-CA', {
        timeZone: 'Africa/Cairo',
      });
      const uniqueEmpIds = [
        ...new Set(
          (body.items as Array<{ empId?: number }>)
            .map((item) => Number(item.empId))
            .filter((id) => Number.isFinite(id) && id > 0),
        ),
      ];
      for (const empId of uniqueEmpIds) {
        const ok = await isEmployeeEligibleForBranchBookings({
          empId,
          branchId: ownership.branchId,
          operationalDate,
          requireCanReceiveBookings: false,
        });
        if (!ok) {
          return NextResponse.json(
            { error: `الموظف #${empId} غير معيَّن على فرع ${ownership.branchId}` },
            { status: 400 },
          );
        }
      }
    }

    if (body.paymentAllocations != null && !Array.isArray(body.paymentAllocations)) {
      return NextResponse.json({ error: 'بيانات طرق الدفع غير صالحة' }, { status: 400 });
    }

    const db = await getPool();
    const existingSnap = await db.request()
      .input('id', sql.Int, invID)
      .query(`SELECT invID FROM dbo.TblinvServHead WHERE invID=@id AND invType=N'مبيعات'`);
    if (!existingSnap.recordset.length)
      return NextResponse.json({ error: 'الفاتورة غير موجودة' }, { status: 404 });

    let targetRecalcScopes: import('@/lib/payroll/employee-target/employee-target-recalc-scope').TargetRecalcScope[] = [];

    const auditResult = await executeAuditedAction({
      actionType: versionIntent?'versioned_reissue_invoice':'edit_invoice',
      user: sessionUser,
      entityId: invID,
      request: req,
      actionMethod: 'PUT',
      endpointPath: `/api/sales/${invID}`,
      reason: correctionReason,
      loadOldData: async (transaction) => {
        await denyEditOfStagingClaimedSale(transaction,invID);
        try{correctionProof=await proveInvoiceCorrection(transaction,{tenantId:String(sessionUser.TenantId),invoiceId:invID,ownership,action:'edit',body,actorUserId:userID});}
        catch(e){if(e instanceof InvoiceCorrectionError&&e.details)confirmDetails=e.details;throw e;}
        registerProductCorrectionMutation(transaction,{tenantId:String(sessionUser.TenantId),branchId:ownership.branchId,actorUserId:userID},invID);
        const snapshot = isPosPortEnabled()
          ? await getSaleSnapshot(transaction, invID)
          : await getInvoiceSnapshot(transaction, invID);
        if(versionIntent){
          if(!snapshot)throw new InvoiceCorrectionError('تعذر إثبات أصل الفاتورة');
          if(correctionProof.cashTotal<=0||correctionProof.cashTotal!==correctionProof.total)throw new InvoiceCorrectionError('إعادة الإصدار بنفس المال تحتاج تحصيلًا كاملاً مثبتًا');
          versionState=await readInvoiceVersion(transaction,versionScope);
          const plain=snapshot as unknown as Record<string,unknown>;
          if(versionToken(plain,versionState)!==versionIntent.expectedRevisionToken)throw new InvoiceCorrectionError('تغيرت نسخة الفاتورة؛ أعد تحميل المعاينة');
          noMutation=isExactReissuePayload(plain,body);
        }
        return snapshot as unknown as Record<string, unknown> | null;
      },
      execute: async (transaction) => {
        await guardDecemberInvoiceMutation(transaction, invID);
        await assertReferralInvoiceNotMutated(transaction, String(sessionUser.TenantId), invID);
        { const { assertCutPassInvoiceNotEdited } = await import('@/lib/cut-pass/saleTransaction');
          await assertCutPassInvoiceNotEdited(transaction, String(sessionUser.TenantId), invID); }
        { const { assertCommerceInvoiceNotEdited } = await import('@/lib/commerce/posPickup.service');
          await assertCommerceInvoiceNotEdited(transaction, String(sessionUser.TenantId), invID); }
        await denyEditOfStagingClaimedSale(transaction, invID);
        // Exact same-data reissue is a new audit revision, not a financial mutation.
        // Ordinary or modified reissue always follows the existing update/target pipeline.
        if(versionIntent&&noMutation)return {invID,invType:'مبيعات',updated:true,paymentMethodId:correctionProof.paymentMethodId,isSplitPayment:false};
        // Both legacy update paths default a missing/zero header to method 1.
        await assertNoCutClubInternalPayment(transaction, Number(body.paymentMethodId || 1), body.paymentAllocations ?? []);
        const updateInput = {
        preserveCash:true,
        lineKinds:correctionProof.lineKinds,
        clientId: body.clientId,
        subTotal: body.subTotal,
        dis: body.dis,
        disVal: body.disVal,
        grandTotal: body.grandTotal,
        totalBonus: body.totalBonus,
        payCash: body.payCash,
        payVisa: body.payVisa,
        paymentMethodId: correctionProof.paymentMethodId,
        notes: body.notes,
        items: body.items.map((item: InvoiceItemInput) => ({
          proId: item.proId,
          empId: item.empId,
          serviceId: item.serviceId,
          sPrice: item.sPrice,
          qty: item.qty,
          dis: item.dis,
          disVal: item.disVal,
          discount: item.discount,
          sValue: item.sValue,
          total: item.total,
          bonus: item.bonus,
          notes: item.notes,
        })),
        paymentAllocations: body.paymentAllocations,
        };
        const updated = isPosPortEnabled()
          ? await updateSale(transaction, invID, updateInput, userID)
          : await updateInvoice(transaction, invID, updateInput, userID);
        const diff = correctionProof.paymentDifference;
        if (diff) {
          await postSaleCorrectionDifference(transaction, {
            tenantId: String(sessionUser.TenantId), branchId: ownership.branchId, businessDayId: ownership.businessDayId!,
            invoiceId: invID, direction: diff.direction, amount: diff.amount, newTotal: diff.newTotal,
            paymentMethodId: diff.paymentMethodId, shiftMoveId: diff.shiftMoveId,
          });
        }
        return updated;
      },
      loadNewData: async (transaction) => {
        const snapshot = isPosPortEnabled()
          ? await getSaleSnapshot(transaction, invID)
          : await getInvoiceSnapshot(transaction, invID);
        return snapshot as unknown as Record<string, unknown> | null;
      },
      afterAuditInsert: async ({transaction,auditId,oldData,newData}) => {
        if(versionIntent){
          if(!versionState||!oldData||!newData)throw new InvoiceCorrectionError('دليل النسخ غير مكتمل');
          versionResult=proveVersionedReissue({intent:versionIntent,state:versionState,before:oldData,after:newData,proof:correctionProof,
            pendingTargetScopes:targetRecalcScopes.length,willRecalculateLoyalty:!noMutation&&Boolean(body.clientId),noMutation});
        }
        const eventId=await recordInvoiceCorrectionEvent(transaction,{tenantId:String(sessionUser.TenantId),invoiceId:invID,ownership,actorUserId:userID,actorDisplayName:sessionUser.UserName,reason:correctionReason,proof:correctionProof,oldData,newData,auditId,versionEvidence:versionResult});
        await accountProductTargetCorrection(transaction,{tenantId:String(sessionUser.TenantId),branchId:ownership.branchId,actorUserId:userID},invID,eventId);
      },
      beforeCommit: async ({ transaction, oldData, newData }) => {
        if(versionIntent&&noMutation)return; // no invoice edit occurred; no target effect to reverse/repost
        const { enqueueTargetRecalcFromInvoiceSnapshots } = await import(
          '@/lib/payroll/employee-target/employee-target-invoice-sync'
        );
        targetRecalcScopes = await enqueueTargetRecalcFromInvoiceSnapshots({
          transaction,
          beforeSnapshot: oldData,
          afterSnapshot: newData,
          reason: 'invoice_update',
          sourceType: 'TblinvServHead',
          sourceRef: String(invID),
        });
      },
    });

    // CUT CLUB referral tree (off unless switched on): an edit can change whether the invoice counts.
    if(!(versionIntent&&noMutation))queueReferralTreeSync(invID, 'sale');

    // Recalculate loyalty points after the audited transaction commits
    if (body.clientId && !(versionIntent&&noMutation)) {
      try {
        await db.request()
          .input('invID', sql.Int, invID)
          .input('invType', sql.NVarChar(20), 'مبيعات')
          .input('UserID', sql.Int, userID).query(`
            EXEC [dbo].[sp_Loyalty_EarnPointsFromSale]
              @invID = @invID,
              @invType = @invType,
              @UserID = @UserID
          `);
      } catch (loyaltyErr) {
        console.error('[api/sales/id] Loyalty recalc error:', loyaltyErr);
      }
    }

    // Best-effort target processing — invoice already committed; durable request remains if this fails
    if (targetRecalcScopes.length > 0) {
      const { tryProcessAfterInvoiceCommit } = await import(
        '@/lib/payroll/employee-target/employee-target-invoice-sync'
      );
      void tryProcessAfterInvoiceCommit({
        scopes: targetRecalcScopes,
        actorUserId: userID,
      });
    }

    return NextResponse.json({
      invID,
      invType: 'مبيعات',
      updated: true,
      auditId: auditResult.auditId,
      data: auditResult.data,
      ...(versionResult?{versionedReissue:true,revision:versionResult.revisionAfter,ledgerStable:versionResult.ledgerStable}:{}),
    });
  } catch (err: unknown) {
    if(err instanceof InvoiceCorrectionError)return NextResponse.json({error:err.message,...(err.details??{})},{status:err.statusCode});
    if (isAuditedActionError(err)) {
      return NextResponse.json({ error: err.message, auditId: err.failedAuditId, ...(confirmDetails??{}) }, { status: err.statusCode || 500 });
    }
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[api/sales/id] PUT error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// DELETE /api/sales/[id] — Delete sale invoice (executes immediately, audited)
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireTenantSession();
    if (session instanceof NextResponse) return session;

    const { id } = await params;
    const invID = parseInt(id);
    if (isNaN(invID)) return NextResponse.json({ error: 'Invalid invID' }, { status: 400 });

    const body = await req.json().catch(() => ({}));
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';

    if (!reason || reason.length>500) {
      return NextResponse.json(
        { success: false, error: 'سبب مسح فاتورة المبيعات مطلوب' },
        { status: 400 },
      );
    }

    const loaded = await loadAndAuthorizeFinancialMutation(
      session.UserID,
      { kind: 'invoice', id: invID, invType: 'مبيعات' },
      body,
    );
    if (!loaded.ok) return loaded.response;

    let targetRecalcScopes: import('@/lib/payroll/employee-target/employee-target-recalc-scope').TargetRecalcScope[] = [];

    let correctionProof:CorrectionProof;
    let reversalCashMoveId:number|undefined;
    const auditResult = await executeAuditedAction({
      actionType: 'delete_invoice',
      retryConfirmedDeadlocks: true,
      user: session,
      entityId: invID,
      request: req,
      actionMethod: 'DELETE',
      endpointPath: `/api/sales/${invID}`,
      reason,
      loadOldData: async (transaction) => {
        correctionProof=await proveInvoiceCorrection(transaction,{tenantId:String(session.TenantId),invoiceId:invID,ownership:loaded.ownership,action:'cancel',body,actorUserId:session.UserID});
        registerProductCorrectionMutation(transaction,{tenantId:String(session.TenantId),branchId:loaded.ownership.branchId,actorUserId:session.UserID},invID);
        const snapshot = isPosPortEnabled()
          ? await getSaleSnapshot(transaction, invID)
          : await getInvoiceSnapshot(transaction, invID);
        if (!snapshot) return null;
        const referral = await getReferralRefundAuditSnapshot(transaction, String(session.TenantId), invID);
        const cutClubClaim=await getStagingClaimAuditSnapshot(transaction,{
          trustedTenantId:String(session.TenantId),trustedBranchId:loaded.ownership.branchId,invoiceId:invID,
        });
        return { ...(snapshot as unknown as Record<string, unknown>), ...(referral ? { referral } : {}),
          ...(cutClubClaim?{cutClubClaim}:{}) };
      },
      execute: async (transaction) => {
        await guardDecemberInvoiceMutation(transaction, invID, 'delete');
        { const { reverseCutPassBeforeSaleDeletion } = await import('@/lib/cut-pass/saleTransaction');
          await reverseCutPassBeforeSaleDeletion(transaction, String(session.TenantId), invID); }
        { const { reopenCommerceOrderBeforeSaleDeletion } = await import('@/lib/commerce/posPickup.service');
          await reopenCommerceOrderBeforeSaleDeletion(transaction, String(session.TenantId), invID); }
        await reverseReferralInvoiceOnFullRefund(transaction, { tenantId: String(session.TenantId), invoiceId: invID, actorUserId: session.UserID, branchId:loaded.ownership.branchId });
        await reverseStagingClaimBeforeSaleDeletion(transaction, {
          trustedTenantId:session.TenantId,
          trustedBranchId:loaded.ownership.branchId,
          invoiceId:invID,
        });
        if(correctionProof.disposition==='refund'){
          const ports=await buildPosPortsForStaffUser(session.UserID);
          if(String(ports.tenantId).toLowerCase()!==String(session.TenantId).toLowerCase()) throw new Error('تعذر إثبات منشأة رد الدفع');
          let reversalId:number;
          if(correctionProof.registryCashId){
            const reversal=await removeSaleCashMove(transaction,ports.actor,{tenantId:String(session.TenantId),saleInvId:invID,invType:'مبيعات',
              ...(correctionProof.refundShiftMoveId?{reversalShiftInstanceId:correctionProof.refundShiftMoveId}:{})});
            if(!reversal.treasuryOwned || !reversal.reversedCashMoveId) throw new Error('رد الخزنة غير مثبت');
            reversalId=reversal.reversedCashMoveId;
          }else{
            reversalId=await reverseLegacySaleForCorrection(transaction,{tenantId:String(session.TenantId),branchId:loaded.ownership.branchId,
              businessDayId:loaded.ownership.businessDayId!,shiftMoveId:loaded.ownership.shiftMoveId!,invoiceId:invID,cashMoveId:correctionProof.legacyCashId!,
              ...(correctionProof.refundShiftMoveId?{reversalShiftMoveId:correctionProof.refundShiftMoveId}:{})});
          }
          const check=await new sql.Request(transaction).input('original',sql.Int,correctionProof.cashIds[0]).input('reverse',sql.Int,reversalId).query(`
            SELECT r.ID FROM dbo.TblCashMove r JOIN dbo.TblCashMove o ON o.ID=r.ReversalOfCashMoveId
            WHERE r.ID=@reverse AND o.ID=@original AND o.IsReversed=1
              AND r.BranchID=o.BranchID AND r.BusinessDayID=o.BusinessDayID
              AND r.PaymentMethodID=o.PaymentMethodID AND r.GrandTolal=-o.GrandTolal AND r.inOut=o.inOut`);
          if(check.recordset.length!==1)throw new Error('طرفا الرد المالي غير متطابقين');
          if(correctionProof.differenceCashIds?.length){
            // Earlier edits posted refund / extra-collection moves; reverse them too so the net collection goes back.
            await reverseSaleCorrectionDifferences(transaction,{tenantId:String(session.TenantId),branchId:loaded.ownership.branchId,
              businessDayId:loaded.ownership.businessDayId!,invoiceId:invID,cashMoveIds:correctionProof.differenceCashIds,
              shiftMoveId:correctionProof.refundShiftMoveId??loaded.ownership.shiftMoveId!});
          }
          reversalCashMoveId=reversalId;
        }
        return isPosPortEnabled()
          ? deleteSale(transaction, invID, loaded.ownership.branchId, session.UserID,true)
          : deleteInvoice(transaction, invID, loaded.ownership.branchId,true);
      },
      loadNewData: async () => null,
      afterAuditInsert: async ({transaction,auditId,oldData,newData}) => {
        const eventId=await recordInvoiceCorrectionEvent(transaction,{tenantId:String(session.TenantId),invoiceId:invID,ownership:loaded.ownership,actorUserId:session.UserID,actorDisplayName:session.UserName,reason,proof:correctionProof,oldData,newData,auditId,reversalCashMoveId});
        await accountProductTargetCorrection(transaction,{tenantId:String(session.TenantId),branchId:loaded.ownership.branchId,actorUserId:session.UserID},invID,eventId);
      },
      beforeCommit: async ({ transaction, oldData }) => {
        const { enqueueTargetRecalcFromInvoiceSnapshots } = await import(
          '@/lib/payroll/employee-target/employee-target-invoice-sync'
        );
        targetRecalcScopes = await enqueueTargetRecalcFromInvoiceSnapshots({
          transaction,
          beforeSnapshot: oldData,
          afterSnapshot: null,
          reason: 'invoice_delete',
          sourceType: 'TblinvServHead',
          sourceRef: String(invID),
        });
      },
    });

    if (targetRecalcScopes.length > 0) {
      const { tryProcessAfterInvoiceCommit } = await import(
        '@/lib/payroll/employee-target/employee-target-invoice-sync'
      );
      void tryProcessAfterInvoiceCommit({
        scopes: targetRecalcScopes,
        actorUserId: session.UserID,
      });
    }

    // CUT CLUB referral tree (off unless CUT_CLUB_REFERRAL_TREE_ENABLED): take back rewards that rested on
    // this invoice, in its own transaction after the delete committed.
    queueReferralTreeSync(invID, 'refund');

    return NextResponse.json({
      success: true,
      message: 'تم حذف الفاتورة',
      auditId: auditResult.auditId,
    });

  } catch (err: unknown) {
    if (isAuditedActionError(err)) {
      const isValidation = err.message.includes('تتطلب سبباً') || err.message.includes('مطلوب');
      return NextResponse.json(
        { success: false, error: err.message, auditId: err.failedAuditId },
        { status: isValidation ? 400 : err.statusCode || 500 },
      );
    }
    const msg = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

