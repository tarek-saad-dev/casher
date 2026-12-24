// ============================================
// GET /api/pos/client-inventory
// POS Integration - Get Client Active Inventory
// ============================================

import { NextRequest, NextResponse } from "next/server";
import type {
  POSClientInventoryResponse,
  StoreErrorResponse,
} from "@/lib/store/store.types";
import { getClientInventory } from "@/lib/store/inventory.service";
import { getPool, sql } from "@/lib/db";
import { authenticate, isAuthResult } from "@/lib/api-auth";
import { rewardPricingV2Enabled } from "@/lib/cut-club/rewardPricingV2";
import { mysteryBoxEnabled } from "@/lib/cut-club/mysteryBox";

export const runtime = "nodejs";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export async function OPTIONS(): Promise<NextResponse> {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders,
  });
}

/**
 * GET /api/pos/client-inventory
 * 
 * Query params:
 * - clientId: number
 * 
 * Returns only ACTIVE inventory items for POS usage
 */
export async function GET(
  req: NextRequest,
): Promise<NextResponse<POSClientInventoryResponse | StoreErrorResponse>> {
  const auth = await authenticate();
  if (!isAuthResult(auth)) return auth as NextResponse<StoreErrorResponse>;

  try {
    const { searchParams } = new URL(req.url);
    const clientIdParam = searchParams.get("clientId");

    if (!clientIdParam) {
      return NextResponse.json(
        { ok: false, error: "clientId is required" },
        { status: 400, headers: corsHeaders },
      );
    }

    const clientId = parseInt(clientIdParam, 10);
    if (isNaN(clientId) || clientId <= 0) {
      return NextResponse.json(
        { ok: false, error: "Invalid clientId" },
        { status: 400, headers: corsHeaders },
      );
    }

    // Get client name
    const db = await getPool();
    const clientResult = await db
      .request()
      .input("clientId", sql.Int, clientId)
      .input("tenantId", sql.UniqueIdentifier, auth.tenantId)
      .query(`
        SELECT Name
        FROM [dbo].[TblClient]
        WHERE ClientID = @clientId AND TenantId = @tenantId
      `);

    if (clientResult.recordset.length === 0) {
      return NextResponse.json(
        { ok: false, error: "Client not found" },
        { status: 404, headers: corsHeaders },
      );
    }

    const clientName = clientResult.recordset[0].Name || "";

    // Get active inventory items only
    const activeItems = await getClientInventory(clientId, "ACTIVE");

    // A prize voucher is an ordinary reward voucher; the cashier only gets a label saying it came from the box.
    let mysteryBoxInventoryIds: number[] | undefined;
    if (mysteryBoxEnabled() && activeItems.length > 0) {
      const fromBox = await db.request()
        .input("clientId", sql.Int, clientId)
        .input("tenantId", sql.UniqueIdentifier, auth.tenantId)
        .query<{ InventoryId: number }>(`
          SELECT c.InventoryId
          FROM dbo.CutClubRewardCommand c
          JOIN dbo.TblLoyaltyStoreItem b ON b.ItemID = c.ItemId AND b.ItemType = N'MYSTERY_BOX'
          JOIN dbo.TblClientInventory i ON i.InventoryID = c.InventoryId AND i.ClientID = c.CustomerId AND i.Status = N'ACTIVE'
          WHERE c.CustomerId = @clientId AND c.TenantId = @tenantId
        `);
      mysteryBoxInventoryIds = fromBox.recordset.map((r: { InventoryId: number }) => Number(r.InventoryId));
    }

    const response: POSClientInventoryResponse = {
      ok: true,
      clientId,
      clientName,
      activeItems,
      ...(rewardPricingV2Enabled() ? { serviceDiscountRewards: true } : {}),
      ...(mysteryBoxInventoryIds ? { mysteryBoxInventoryIds } : {}),
    };

    return NextResponse.json(response, { headers: corsHeaders });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[api/pos/client-inventory] GET error:", message);
    return NextResponse.json(
      { ok: false, error: "Failed to load client inventory" },
      { status: 500, headers: corsHeaders },
    );
  }
}
