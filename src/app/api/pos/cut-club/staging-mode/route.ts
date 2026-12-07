import { NextRequest, NextResponse } from "next/server";
import { authenticate, isAuthResult, requirePageAccess } from "@/lib/api-auth";
import { validateUserBranchAccess } from "@/lib/branch";
import { getPool } from "@/lib/db";
import { isCutClubCashierBranchApproved } from "@/lib/cut-club/cashierProductionBranchPolicy";
import { STAGING_VOUCHER_INVOICE_FLAG, requireCutClubZeroPayment, previewStagingVoucher } from "@/lib/cut-club/stagingInvoiceClaim";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Robots-Tag": "noindex" };

// This status is NOT a release flag for customers or the production cashier.
// It only controls a staging-only voucher input in the authenticated POS UI.
export async function GET() {
  const disabled = () => NextResponse.json({ enabled: false }, { headers });
  if (process.env[STAGING_VOUCHER_INVOICE_FLAG] !== "true") return disabled();
  const staff = await authenticate();
  if (!isAuthResult(staff)) return staff;
  try {
    const branch = await validateUserBranchAccess(staff.userId, staff.activeBranchId);
    if (!branch.canOperate || !isCutClubCashierBranchApproved({
      trustedTenantId: staff.tenantId,
      trustedBranchId: staff.activeBranchId,
      allowlistJson: process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON,
    })) return disabled();
    const check = await (await getPool()).request().query<{
      DbName: string; LoginName: string; HasClaimTable: number;
    }>(`
      SELECT DB_NAME() AS DbName, SUSER_SNAME() AS LoginName,
        CASE WHEN OBJECT_ID(N'dbo.CutClubVoucherInvoiceClaim', N'U') IS NOT NULL
          THEN 1 ELSE 0 END AS HasClaimTable
    `);
    const context = check.recordset[0];
    await requireCutClubZeroPayment(await getPool(),staff.tenantId,staff.activeBranchId);
    return NextResponse.json({
      enabled: context?.DbName === "last132_agent" &&
        context?.LoginName === "drvo_agent" && context?.HasClaimTable === 1,
    }, { headers });
  } catch {
    return disabled();
  }
}


// POS-only preview. No inventory consumption, invoice writes or cache.
export async function POST(req:NextRequest){
  const staff=await requirePageAccess('/income/pos');
  if(!isAuthResult(staff))return staff;
  try{
    const body=await req.json();
    if(!body||!Number.isSafeInteger(body.clientId)||body.clientId<=0||
        typeof body.code!=='string'||! /^[A-Z0-9-]{6,100}$/.test(body.code))
      return NextResponse.json({error:'راجع كود القسيمة والعميل'},{status:400,headers});
    const branch=await validateUserBranchAccess(staff.userId,staff.activeBranchId);
    if(!branch.canOperate)return NextResponse.json({error:'الفرع غير متاح'},{status:403,headers});
    const quote=await previewStagingVoucher(await getPool(),{
      trustedTenantId:staff.tenantId,trustedBranchId:staff.activeBranchId,
      trustedClientId:body.clientId,voucherCode:body.code,
    });
    return NextResponse.json(quote,{headers});
  }catch{
    return NextResponse.json({error:'القسيمة غير متاحة لهذا العميل أو الخدمة غير معتمدة'},{status:409,headers});
  }
}
