/**
 * CUT CLUB 2.0: STAGING-ONLY atomic POS invoice + voucher claim.
 *
 * Runs inside the SAME SQL Transaction as TblinvServHead/Detail/Payment.
 * No background jobs, post-commit compensation, public auth or customer ID
 * from voucher code. Never executes writes on last132 production.
 *
 * Trial/legacy 74 customer vouchers on last132 are not migrated or touched.
 */
import "server-only";
import sql from "mssql";
import type {ConnectionPool,Transaction,Request as SqlRequest} from "mssql";
import { isCutClubCashierBranchApproved } from "./cashierProductionBranchPolicy";
import { verifyApprovedCutClubService } from "./reviewedServiceEntitlements";

export const STAGING_VOUCHER_INVOICE_FLAG =
  "CUT_CLUB_STAGING_CLAIM_WRITE_ENABLED" as const;

export const approvedProductionRewardToService = Object.freeze({
  15: 39, 16: 22, 17: 11, 18: 9,
} as const);

export const CUT_CLUB_CASHER_BOOT_TENANT =
  "413d433e-f36b-1410-8820-009ec495c7e1";

export function stagingServiceApprovalJson(): string {
  return JSON.stringify(Object.fromEntries(
    Object.entries(approvedProductionRewardToService).map(([item, service]) =>
      [CUT_CLUB_CASHER_BOOT_TENANT + ":" + item, service]),
  ));
}

/** Code is supplied by authorized POS cashier at sale creation, not auth. */
const voucherFormat = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Z0-9-]{6,100}$/.test(v);
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(v);

// The driver accepts either parent at runtime; its declarations split the
// supported constructor into overloads, which cannot accept a union directly.
function requestForConnection(parent:ConnectionPool|Transaction):SqlRequest {
  const Request=sql.Request as new (parent:ConnectionPool|Transaction)=>SqlRequest;
  return new Request(parent);
}

/** Always interrogate the connection actually owning the transaction. */
async function connectionContext(tx: sql.Transaction | sql.ConnectionPool): Promise<{
  isStaging: boolean; hasClaimTable: boolean;
}> {
  const r = await requestForConnection(tx).query<{
    DbName: string; LoginName: string; HasClaimTable: number;
  }>(`
    SELECT DB_NAME() AS DbName, SUSER_SNAME() AS LoginName,
      CASE WHEN OBJECT_ID(N'dbo.CutClubVoucherInvoiceClaim', N'U') IS NOT NULL
        THEN 1 ELSE 0 END AS HasClaimTable
  `);
  if (r.recordset.length !== 1) throw Error("CUT_CLUB_DB_CONTEXT_UNVERIFIED");
  const c = r.recordset[0];
  return {
    isStaging: c.DbName === "last132_agent" && c.LoginName === "drvo_agent",
    hasClaimTable: c.HasClaimTable === 1,
  };
}
async function requireStagingWrites(tx: sql.Transaction | sql.ConnectionPool): Promise<void> {
  if (process.env[STAGING_VOUCHER_INVOICE_FLAG] !== "true")
    throw Error("CUT_CLUB_STAGING_WRITE_DISABLED");
  const ctx = await connectionContext(tx);
  if (!ctx.isStaging || !ctx.hasClaimTable)
    throw Error("CUT_CLUB_STAGING_CONNECTION_OR_CLAIM_SCHEMA_UNVERIFIED");
}

export const CUT_CLUB_ZERO_PAYMENT_LABEL = "بدون تحصيل - CUT CLUB";
export function cutClubReservedPaymentMethod(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw=env.CUT_CLUB_STAGING_ZERO_PAYMENT_METHOD_ID;
  if (!raw || !/^[1-9][0-9]{0,9}$/.test(raw)) return undefined;
  const id=Number(raw);
  return id<=2147483647 ? id : undefined;
}

/** Independent, staging-only payment capability. A configured ID alone is
 * insufficient; verify the actual SQL connection, branch, row and enabled
 * trigger. Writers repeat this on their own transaction before any invoice.
 */
export async function requireCutClubZeroPayment(
  tx: sql.Transaction | sql.ConnectionPool, tenantId: string, branchId: number,
): Promise<number> {
  if (process.env.CUT_CLUB_STAGING_ZERO_PAYMENT_ENABLED !== "true" ||
      tenantId.toLowerCase() !== CUT_CLUB_CASHER_BOOT_TENANT ||
      branchId===2 ||
      !isCutClubCashierBranchApproved({trustedTenantId:tenantId,trustedBranchId:branchId,
        allowlistJson:process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON ?? ""}))
    throw Error("CUT_CLUB_ZERO_PAYMENT_NOT_READY");
  await requireStagingWrites(tx);
  const id=cutClubReservedPaymentMethod();
  const approvedHash=process.env.CUT_CLUB_STAGING_ZERO_TRIGGER_SHA256;
  if (!approvedHash || !/^[a-f0-9]{64}$/i.test(approvedHash))
    throw Error("CUT_CLUB_ZERO_PAYMENT_NOT_READY");
  if (id===undefined || id===Number(process.env.DECEMBER_EXAM_ZERO_PAYMENT_METHOD_ID))
    throw Error("CUT_CLUB_ZERO_PAYMENT_NOT_READY");
  const r=await requestForConnection(tx).input("tenant",sql.UniqueIdentifier,tenantId)
    .input("id",sql.Int,id).input("label",sql.NVarChar(50),CUT_CLUB_ZERO_PAYMENT_LABEL)
    .input("hash",sql.VarChar(64),approvedHash.toUpperCase())
    .input("branch",sql.Int,branchId)
    .query<{ok:number}>(`
      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM dbo.TblPaymentMethods WITH (HOLDLOCK)
        WHERE TenantId=@tenant AND PaymentID=@id AND PaymentMethod=@label
      ) AND (SELECT COUNT(*) FROM dbo.TblPaymentMethods WITH (HOLDLOCK)
        WHERE TenantId=@tenant AND PaymentMethod=@label)=1
      AND EXISTS(SELECT 1 FROM dbo.Location WITH (HOLDLOCK)
        WHERE TenantId=@tenant AND LegacyBranchId=@branch AND Status=N'active')
      AND (SELECT COUNT(*) FROM dbo.TblSettingValues WITH (HOLDLOCK)
        WHERE Name=N'SplitClearingMethodID')=1
      AND EXISTS(SELECT 1 FROM dbo.TblSettingValues WITH (HOLDLOCK)
        WHERE Name=N'SplitClearingMethodID' AND TRY_CONVERT(int,Value)>0
          AND TRY_CONVERT(int,Value)<>@id)
      AND EXISTS (
        SELECT 1 FROM sys.triggers WHERE object_id=OBJECT_ID(N'dbo.InsCashMoveSales')
          AND parent_id=OBJECT_ID(N'dbo.TblinvServHead') AND is_disabled=0
          AND OBJECT_DEFINITION(object_id) LIKE N'%CUT_CLUB_ZERO_PAYMENT_STAGING_GUARD%'
          AND CONVERT(varchar(64),HASHBYTES('SHA2_256',OBJECT_DEFINITION(object_id)),2)=@hash
      ) THEN 1 ELSE 0 END AS ok
    `);
  if (r.recordset.length!==1 || r.recordset[0]?.ok!==1)
    throw Error("CUT_CLUB_ZERO_PAYMENT_NOT_READY");
  return id;
}

/** Never allow the configured internal method in ordinary sale allocations. */
export function denyCutClubReservedPayment(
  headerId: number | undefined, allocations: readonly {paymentMethodId:number}[],
): void {
  const reserved=cutClubReservedPaymentMethod();
  if (reserved!==undefined && (Number(headerId)===reserved ||
      allocations.some(a=>Number(a.paymentMethodId)===reserved)))
    throw Error("CUT_CLUB_RESERVED_PAYMENT_METHOD");
}

/** Check the persisted label as well as the environment ID. Removing an
 * environment flag must not turn a previously provisioned internal method
 * into a regular cash account. The transaction holds the selected rows. */
export async function assertNoCutClubInternalPayment(
  tx:sql.Transaction, headerId:number|undefined,
  allocations:readonly {paymentMethodId:number}[],
):Promise<void>{
  denyCutClubReservedPayment(headerId,allocations);
  const ids=[...new Set([headerId,...allocations.map(a=>a.paymentMethodId)]
    .map(Number).filter(id=>Number.isSafeInteger(id)&&id>0&&id<=2147483647))];
  if(ids.length===0)return;
  // One bound parameter per id: OPENJSON needs database compatibility level 130,
  // which the staging copy of last132 does not have.
  const req=new sql.Request(tx).input("label",sql.NVarChar(50),CUT_CLUB_ZERO_PAYMENT_LABEL);
  ids.forEach((id,i)=>req.input("id"+i,sql.Int,id));
  const r=await req.query<{blocked:number}>(`
      SELECT TOP (1) 1 AS blocked FROM dbo.TblPaymentMethods WITH (HOLDLOCK)
      WHERE PaymentMethod=@label AND PaymentID IN (${ids.map((_,i)=>"@id"+i).join(",")})
    `);
  if(r.recordset.length)throw Error("CUT_CLUB_RESERVED_PAYMENT_METHOD");
}

export type ClaimedVoucher = Readonly<{
  InventoryID: number; ItemID: number; ClientID: number;
  Quantity: number; Status: string; UsedInvID: number | null;
  ExpiresAt: Date | null; ItemType: string; ServiceID: number | null;
  SalonID: number | null;
}>;

export function eligibleStagingVoucher(
  voucher: ClaimedVoucher, trustedClientId: number, nowMs: number,
): boolean {
  const expiry = voucher.ExpiresAt === null ? null : new Date(voucher.ExpiresAt).getTime();
  return positive(voucher.InventoryID) && positive(voucher.ItemID) &&
    voucher.ClientID === trustedClientId && voucher.Quantity === 1 &&
    voucher.Status === "ACTIVE" && voucher.UsedInvID === null &&
    voucher.ItemType === "FREE_SERVICE" && voucher.SalonID === null &&
    (expiry === null || (Number.isFinite(expiry) && expiry > nowMs));
}

export type StageInvoiceLine = Readonly<{
  ProID: number; SPrice: number; SPriceAfterDis: number; Qty: number;
}>;
export function eligibleStagingInvoiceBenefit(
  lines: readonly StageInvoiceLine[],
): boolean {
  const line = lines[0];
  return lines.length === 1 && line !== undefined &&
    Number(line.Qty) === 1 &&
    Number.isFinite(Number(line.SPrice)) && Number(line.SPrice) > 0 &&
    Number.isFinite(Number(line.SPriceAfterDis)) &&
    Number(line.SPriceAfterDis) === 0;
}

/** A voucher is a free service, not a cash, card, or split payment.
 * This is a fail-closed prerequisite, not admission to zero-payment checkout.
 */
export function assertVoucherZeroCollection(input: Readonly<{
  grandTotal: number; payCash: number; payVisa: number;
  isSplitPayment: boolean;
  activeAllocations: readonly unknown[];
  paymentAllocations: readonly { amount: number }[];
  headerPaymentMethodId: number; clearingMethodId: number;
}>): void {
  if (input.grandTotal !== 0 || input.payCash !== 0 || input.payVisa !== 0 ||
      input.isSplitPayment !== false || input.activeAllocations.length !== 0 ||
      input.paymentAllocations.some(p => p.amount !== 0) ||
      !positive(input.headerPaymentMethodId) ||
      input.headerPaymentMethodId === input.clearingMethodId)
    throw Error("CUT_CLUB_VOUCHER_ZERO_COLLECTION_REQUIRED");
}

/** Check persisted financial effects, including legacy triggers, before claim.
 * Never delete unexpected ledger rows: throw and roll back the entire sale.
 */
export async function assertVoucherInvoiceHasNoCollection(
  tx: sql.Transaction, invoiceId: number,
): Promise<void> {
  const result = await new sql.Request(tx).input("invoiceId", sql.Int, invoiceId)
    .query<{ ok: number }>(`
      SELECT CASE WHEN EXISTS (
        SELECT 1 FROM dbo.TblinvServHead
        WHERE invID=@invoiceId AND invType=N'مبيعات'
          AND GrandTotal=0 AND Payment=0 AND PayDue=0 AND PayCash=0 AND PayVisa=0
      ) AND NOT EXISTS (
        SELECT 1 FROM dbo.TblCashMove WHERE invID=@invoiceId AND invType=N'مبيعات'
      ) AND NOT EXISTS (
        SELECT 1 FROM dbo.TblinvServPayment WHERE invID=@invoiceId AND invType=N'مبيعات'
      ) THEN 1 ELSE 0 END AS ok
    `);
  if (result.recordset.length !== 1 || result.recordset[0]?.ok !== 1)
    throw Error("CUT_CLUB_VOUCHER_UNEXPECTED_COLLECTION");
  // These tables are part of the reviewed financial schema. Missing schema
  // fails closed; never delete a surprising registry or loyalty row.
  const effects=await new sql.Request(tx)
    .input("invoiceId",sql.Int,invoiceId)
    .input("saleKey",sql.NVarChar(256),`pos-sale:مبيعات:${invoiceId}`)
    .input("sourceRef",sql.NVarChar(256),`pos-sale:${invoiceId}`)
    .query<{ok:number}>(`
      SELECT CASE WHEN NOT EXISTS(
        SELECT 1 FROM dbo.TreasuryMovementRegistry WITH(UPDLOCK,HOLDLOCK)
        WHERE IdempotencyKey=@saleKey OR OriginalIdempotencyKey=@saleKey OR SourceRef=@sourceRef
      ) AND NOT EXISTS(
        SELECT 1 FROM dbo.TblLoyaltyPointLedger WITH(UPDLOCK,HOLDLOCK)
        WHERE SourceInvID=@invoiceId
      ) THEN 1 ELSE 0 END AS ok
    `);
  if(effects.recordset.length!==1||effects.recordset[0]?.ok!==1)
    throw Error("CUT_CLUB_VOUCHER_UNEXPECTED_LEDGER");
}

type VoucherLookupInput = Readonly<{
  trustedTenantId:string; trustedClientId:number; voucherCode:string;
}>;
async function resolveStagingVoucher(tx:sql.Transaction,input:VoucherLookupInput){
  const found = await new sql.Request(tx)
    .input("code", sql.NVarChar(100), input.voucherCode)
    .input("tenantId", sql.UniqueIdentifier, input.trustedTenantId)
    .input("clientId", sql.Int, input.trustedClientId)
    .query<ClaimedVoucher>(`
      SELECT TOP (2)
        ci.InventoryID, ci.ItemID, ci.ClientID, ci.Quantity,
        ci.Status, ci.UsedInvID, ci.ExpiresAt,
        si.ItemType, si.ServiceID, si.SalonID
      FROM dbo.TblClientInventory AS ci WITH (UPDLOCK, HOLDLOCK)
      INNER JOIN dbo.TblClient AS c ON c.ClientID=ci.ClientID
      INNER JOIN dbo.TblLoyaltyStoreItem AS si ON si.ItemID=ci.ItemID
      WHERE ci.VoucherCode=@code AND ci.ClientID=@clientId
        AND c.TenantId=@tenantId AND si.IsActive=1
        AND si.SalonID IS NULL
    `);
  if (found.recordset.length !== 1) throw Error("CUT_CLUB_CLAIM_NOT_OWNED");
  const voucher = found.recordset[0];
  if (!eligibleStagingVoucher(voucher, input.trustedClientId, Date.now()))
    throw Error("CUT_CLUB_CLAIM_INELIGIBLE");

  const serviceId = await verifyApprovedCutClubService({
    trustedTenantId: input.trustedTenantId,
    rewardItemId: voucher.ItemID,
    dbServiceId: voucher.ServiceID,
    // Owner approved exact mapping; staged code pins this to trusted
    // CASHER_BOOT UUID. No browser-supplied approval. No VPS env override.
    approvalJson: stagingServiceApprovalJson(),
    isActiveTenantService: async (tenantId, id) => {
      const sr = await new sql.Request(tx)
        .input("tenantId", sql.UniqueIdentifier, tenantId)
        .input("id", sql.Int, id)
        .query<{ ProID: number }>(`
          SELECT TOP (2) ProID FROM dbo.TblPro
          WHERE TenantId=@tenantId AND ProID=@id AND isDeleted=0 AND ProType=N'serv'
        `);
      return sr.recordset.length === 1 && sr.recordset[0].ProID === id;
    },
  });
  if (!positive(serviceId)) throw Error("CUT_CLUB_CLAIM_SERVICE_NOT_APPROVED");

  return {voucher,serviceId};
}

/** Read-only preview. The real sale must repeat ownership, price and claim
 * checks under its own transaction; this quote is never an entitlement token. */
export async function previewStagingVoucher(pool:sql.ConnectionPool,input:Readonly<{
  trustedTenantId:string;trustedBranchId:number;trustedClientId:number;voucherCode:string;
}>):Promise<{serviceId:number;originalPrice:number}>{
  if(!positive(input.trustedClientId)||!voucherFormat(input.voucherCode))
    throw Error("CUT_CLUB_CLAIM_BAD_INPUT");
  const tx=new sql.Transaction(pool);
  await tx.begin(sql.ISOLATION_LEVEL.READ_COMMITTED);
  try{
    await requireCutClubZeroPayment(tx,input.trustedTenantId,input.trustedBranchId);
    const {serviceId}=await resolveStagingVoucher(tx,input);
    const result=await new sql.Request(tx).input("tenant",sql.UniqueIdentifier,input.trustedTenantId)
      .input("id",sql.Int,serviceId).query<{Price:number}>(`
        SELECT TOP (2) SPrice1 AS Price FROM dbo.TblPro WITH (HOLDLOCK)
        WHERE TenantId=@tenant AND ProID=@id AND isDeleted=0 AND ProType=N'serv'
      `);
    const originalPrice=Number(result.recordset[0]?.Price);
    if(result.recordset.length!==1||!Number.isFinite(originalPrice)||originalPrice<=0)
      throw Error("CUT_CLUB_CLAIM_CATALOG_PRICE_MISMATCH");
    await tx.commit();
    return {serviceId,originalPrice};
  }catch(e){await tx.rollback().catch(()=>null);throw e;}
}

/** Inside the sale transaction, before commit. Throws => whole invoice rolls back. */
export async function stageVoucherOnNewSale(tx: sql.Transaction, input: Readonly<{
  trustedTenantId: string;
  trustedBranchId: number;
  trustedClientId: number | null;
  invoiceId: number;
  voucherCode?: unknown;
}>): Promise<boolean> {
  if (input.voucherCode === undefined || input.voucherCode === null ||
      input.voucherCode === "") return false; // ordinary POS sale unchanged
  if (!uuid(input.trustedTenantId) || !positive(input.trustedBranchId) ||
      !positive(input.trustedClientId) || !positive(input.invoiceId) ||
      !voucherFormat(input.voucherCode)) throw Error("CUT_CLUB_CLAIM_BAD_INPUT");

  // Never allow active PH1GTEST (branch 2), demo tenants or user-provided scope.
  if (input.trustedBranchId===2 ||
      input.trustedTenantId.toLowerCase()!==CUT_CLUB_CASHER_BOOT_TENANT ||
      !isCutClubCashierBranchApproved({
    trustedTenantId: input.trustedTenantId,
    trustedBranchId: input.trustedBranchId,
    allowlistJson: process.env.CUT_CLUB_STAGING_APPROVED_BRANCHES_JSON ?? "",
  })) throw Error("CUT_CLUB_STAGING_BRANCH_NOT_APPROVED");
  await requireStagingWrites(tx);

  const {voucher,serviceId}=await resolveStagingVoucher(tx,{...input,trustedClientId:input.trustedClientId,voucherCode:input.voucherCode});

  const invoice = await new sql.Request(tx)
    .input("invoiceId", sql.Int, input.invoiceId)
    .input("branchId", sql.Int, input.trustedBranchId)
    .input("clientId", sql.Int, input.trustedClientId)
    .query<{ invID: number }>(`
      SELECT TOP (2) invID FROM dbo.TblinvServHead WITH (UPDLOCK, HOLDLOCK)
      WHERE invID=@invoiceId AND invType=N'مبيعات'
        AND ClientID=@clientId AND BranchID=@branchId
    `);
  if (invoice.recordset.length !== 1)
    throw Error("CUT_CLUB_CLAIM_SALE_NOT_OWNED");

  const lines = await new sql.Request(tx)
    .input("invoiceId", sql.Int, input.invoiceId)
    .input("tenantId", sql.UniqueIdentifier, input.trustedTenantId)
    .query<StageInvoiceLine & { CatalogPrice: number | null }>(`
      SELECT TOP (2) d.ProID, d.SPrice, d.SPriceAfterDis, d.Qty, p.SPrice1 AS CatalogPrice
      FROM dbo.TblinvServDetail d WITH (UPDLOCK, HOLDLOCK)
      LEFT JOIN dbo.TblPro p WITH (HOLDLOCK)
        ON p.ProID=d.ProID AND p.TenantId=@tenantId AND p.isDeleted=0 AND p.ProType=N'serv'
      WHERE d.invID=@invoiceId AND d.invType=N'مبيعات'
    `);
  // Count every persisted sale line, including unknown/foreign/deleted
  // products. Filtering by the reward service or inner-joining the catalog
  // first hides extra lines and incorrectly admits a mixed basket.
  if (!eligibleStagingInvoiceBenefit(lines.recordset) ||
      Number(lines.recordset[0]?.ProID)!==serviceId)
    throw Error("CUT_CLUB_CLAIM_INVOICE_BENEFIT_MISMATCH");
  const matched = lines.recordset[0];
  // Both prices come from persisted SQL rows. No client-supplied quote or
  // floating-point rounding may convert an altered price into an entitlement.
  if (matched.CatalogPrice === null || !Number.isFinite(Number(matched.CatalogPrice)) ||
      Number(matched.CatalogPrice) <= 0 ||
      Number(matched.SPrice) !== Number(matched.CatalogPrice))
    throw Error("CUT_CLUB_CLAIM_CATALOG_PRICE_MISMATCH");

  const claim = await new sql.Request(tx)
    .input("tenantId", sql.UniqueIdentifier, input.trustedTenantId)
    .input("inventoryId", sql.Int, voucher.InventoryID)
    .input("clientId", sql.Int, input.trustedClientId)
    .input("branchId", sql.Int, input.trustedBranchId)
    .input("invoiceId", sql.Int, input.invoiceId)
    .input("serviceId", sql.Int, serviceId)
    .query<{ ClaimID: number }>(`
      INSERT INTO dbo.CutClubVoucherInvoiceClaim
        (TenantId, InventoryID, ClientID, BranchID, InvID, ServiceID, Status)
      OUTPUT INSERTED.ClaimID
      VALUES (@tenantId, @inventoryId, @clientId, @branchId,
              @invoiceId, @serviceId, N'APPLIED')
    `);
  if (claim.recordset.length !== 1)
    throw Error("CUT_CLUB_CLAIM_INSERT_FAILED");

  const consumed = await new sql.Request(tx)
    .input("inventoryId", sql.Int, voucher.InventoryID)
    .input("clientId", sql.Int, input.trustedClientId)
    .input("invoiceId", sql.Int, input.invoiceId)
    .query(`
      UPDATE dbo.TblClientInventory
      SET Status=N'USED', UsedAt=GETDATE(), UsedInvID=@invoiceId
      WHERE InventoryID=@inventoryId AND ClientID=@clientId
        AND Status=N'ACTIVE' AND Quantity=1
        AND UsedInvID IS NULL AND (ExpiresAt IS NULL OR ExpiresAt>GETDATE())
    `);
  if (consumed.rowsAffected?.[0] !== 1)
    throw Error("CUT_CLUB_CLAIM_CONCURRENT_REDEMPTION");

  const log = await new sql.Request(tx)
    .input("inventoryId", sql.Int, voucher.InventoryID)
    .input("clientId", sql.Int, input.trustedClientId)
    .input("invoiceId", sql.Int, input.invoiceId)
    .query(`
      INSERT INTO dbo.TblInventoryUsageLog
        (InventoryID, ClientID, InvID, BookingID, ActionType, UsedAt, Notes)
      VALUES (@inventoryId, @clientId, @invoiceId, NULL, N'USED',
              GETDATE(), N'CUT CLUB staging invoice-atomic claim')
    `);
  if (log.rowsAffected?.[0] !== 1)
    throw Error("CUT_CLUB_CLAIM_USAGE_LOG_FAILED");
  return true;
}

/** Audited cancellation records the linked claim IDs, never the redeemable
 * voucher code. Read in the same transaction as the existing sale snapshot. */
export async function getStagingClaimAuditSnapshot(tx:sql.Transaction, input:Readonly<{
  trustedTenantId:string;trustedBranchId:number;invoiceId:number;
}>):Promise<{claimId:string;inventoryId:number;clientId:number;serviceId:number;status:string}|null>{
  const ctx=await connectionContext(tx);
  if(!ctx.hasClaimTable)return null;
  if(!ctx.isStaging)throw Error("CUT_CLUB_UNREVIEWED_CLAIM_SCHEMA");
  const r=await new sql.Request(tx)
    .input("tenant",sql.UniqueIdentifier,input.trustedTenantId)
    .input("branch",sql.Int,input.trustedBranchId)
    .input("invoice",sql.Int,input.invoiceId)
    .query<{ClaimID:string;InventoryID:number;ClientID:number;ServiceID:number;Status:string}>(`
      SELECT TOP(2) CONVERT(varchar(20),ClaimID) AS ClaimID,InventoryID,ClientID,ServiceID,Status
      FROM dbo.CutClubVoucherInvoiceClaim WITH(UPDLOCK,HOLDLOCK)
      WHERE TenantId=@tenant AND BranchID=@branch AND InvID=@invoice AND Status=N'APPLIED'
    `);
  if(r.recordset.length>1)throw Error("CUT_CLUB_REVERSE_AMBIGUOUS");
  const row=r.recordset[0];
  return row?{claimId:row.ClaimID,inventoryId:row.InventoryID,clientId:row.ClientID,serviceId:row.ServiceID,status:row.Status}:null;
}

/** Called from audited PUT transaction; no silent edit of a claimed invoice. */
export async function denyEditOfStagingClaimedSale(
  tx: sql.Transaction, trustedInvoiceId: number,
): Promise<void> {
  if (!positive(trustedInvoiceId)) throw Error("CUT_CLUB_INVALID_INVOICE");
  const ctx = await connectionContext(tx);
  // Production last132 has no new claim table: no financial mutation here.
  if (!ctx.hasClaimTable) return;
  if (!ctx.isStaging) throw Error("CUT_CLUB_UNREVIEWED_CLAIM_SCHEMA");
  const claim = await new sql.Request(tx)
    .input("invoiceId", sql.Int, trustedInvoiceId)
    .query<{ ClaimID: number }>(`
      SELECT TOP (2) ClaimID FROM dbo.CutClubVoucherInvoiceClaim WITH (UPDLOCK, HOLDLOCK)
      WHERE InvID=@invoiceId AND Status=N'APPLIED'
    `);
  if (claim.recordset.length > 0)
    throw Error("CUT_CLUB_CLAIMED_INVOICE_REQUIRES_CANCEL_REISSUE");
}

/**
 * BEFORE deleting paid invoice, in the SAME audited SQL transaction.
 * Reversal preserves historical claim row, restores voucher availability,
 * and never creates a fake legacy invoice. If the transaction fails later,
 * the reversal and voucher restoration both roll back.
 */
export async function reverseStagingClaimBeforeSaleDeletion(tx: sql.Transaction, input: Readonly<{
  trustedTenantId: string;
  trustedBranchId: number;
  invoiceId: number;
}>): Promise<boolean> {
  if (!uuid(input.trustedTenantId) || !positive(input.trustedBranchId) ||
      !positive(input.invoiceId)) throw Error("CUT_CLUB_REVERSE_INVALID_SCOPE");
  const ctx = await connectionContext(tx);
  if (!ctx.hasClaimTable) return false;
  if (!ctx.isStaging) throw Error("CUT_CLUB_UNREVIEWED_CLAIM_SCHEMA");
  const claims = await new sql.Request(tx)
    .input("tenantId", sql.UniqueIdentifier, input.trustedTenantId)
    .input("invoiceId", sql.Int, input.invoiceId)
    .input("branchId", sql.Int, input.trustedBranchId)
    .query<{ ClaimID: number; InventoryID: number; ClientID: number }>(`
      SELECT TOP (2) ClaimID, InventoryID, ClientID
      FROM dbo.CutClubVoucherInvoiceClaim WITH (UPDLOCK, HOLDLOCK)
      WHERE TenantId=@tenantId AND BranchID=@branchId AND InvID=@invoiceId
        AND Status=N'APPLIED'
    `);
  if (claims.recordset.length === 0) {
    // Never ignore a foreign-tenant claim on the same invoice ID.
    const anyClaim = await new sql.Request(tx)
      .input("invoiceId", sql.Int, input.invoiceId)
      .query<{ ClaimID: number }>(`
        SELECT TOP (1) ClaimID FROM dbo.CutClubVoucherInvoiceClaim
        WHERE InvID=@invoiceId AND Status=N'APPLIED'
      `);
    if (anyClaim.recordset.length) throw Error("CUT_CLUB_REVERSE_TENANT_MISMATCH");
    return false;
  }
  if (claims.recordset.length !== 1)
    throw Error("CUT_CLUB_REVERSE_AMBIGUOUS");
  if (process.env[STAGING_VOUCHER_INVOICE_FLAG] !== "true")
    throw Error("CUT_CLUB_REVERSAL_WRITE_DISABLED");

  const claim = claims.recordset[0];
  // The legacy delete paths can delete cash/head rows by invID alone.
  // Never repair or erase surprising financial history to make a voucher
  // cancellation pass. Keep its claim USED and the whole transaction intact.
  await assertVoucherInvoiceHasNoCollection(tx,input.invoiceId);
  const safe=await new sql.Request(tx)
    .input("invoiceId",sql.Int,input.invoiceId)
    .input("branch",sql.Int,input.trustedBranchId)
    .input("client",sql.Int,claim.ClientID)
    .query<{ok:number}>(`
      SELECT CASE WHEN
        (SELECT COUNT(*) FROM dbo.TblinvServHead WITH (UPDLOCK,HOLDLOCK)
          WHERE invID=@invoiceId)=1
        AND EXISTS(SELECT 1 FROM dbo.TblinvServHead
          WHERE invID=@invoiceId AND invType=N'مبيعات'
          AND ClientID=@client AND BranchID=@branch)
        AND NOT EXISTS(SELECT 1 FROM dbo.TblCashMove WITH (UPDLOCK,HOLDLOCK)
          WHERE invID=@invoiceId)
        THEN 1 ELSE 0 END AS ok
    `);
  if(safe.recordset.length!==1||safe.recordset[0]?.ok!==1)
    throw Error("CUT_CLUB_REVERSE_FINANCIAL_SCOPE_MISMATCH");
  const restored = await new sql.Request(tx)
    .input("inventoryId", sql.Int, claim.InventoryID)
    .input("clientId", sql.Int, claim.ClientID)
    .input("invoiceId", sql.Int, input.invoiceId)
    .query(`
      UPDATE dbo.TblClientInventory
      SET Status=N'ACTIVE', UsedAt=NULL, UsedInvID=NULL
      WHERE InventoryID=@inventoryId AND ClientID=@clientId
        AND Status=N'USED' AND UsedInvID=@invoiceId
    `);
  if (restored.rowsAffected?.[0] !== 1)
    throw Error("CUT_CLUB_REVERSE_VOUCHER_STATE_MISMATCH");

  const reversed = await new sql.Request(tx)
    .input("claimId", sql.BigInt, claim.ClaimID)
    .query(`
      UPDATE dbo.CutClubVoucherInvoiceClaim
      SET Status=N'REVERSED', ReversedAt=SYSUTCDATETIME()
      WHERE ClaimID=@claimId AND Status=N'APPLIED'
    `);
  if (reversed.rowsAffected?.[0] !== 1)
    throw Error("CUT_CLUB_REVERSE_CLAIM_CONCURRENT");
  // The old USED usage log stays as immutable historical evidence. The
  // REVERSED claim status gives the effective entitlement state.
  return true;
}
