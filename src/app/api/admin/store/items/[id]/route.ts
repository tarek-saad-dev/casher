// ============================================
// GET /api/admin/store/items/:id
// PATCH /api/admin/store/items/:id
// DELETE /api/admin/store/items/:id
// Admin Single Item Management
// ============================================

import { NextRequest, NextResponse } from "next/server";
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { requireCatalogOwner, validCatalogId, unsupportedCatalogReference, isOrdinaryCatalogItemType } from '../../catalog-access';
import {
  getStoreItemById,
  updateStoreItem,
  deleteStoreItem,
} from "@/lib/store/store.service";

export const runtime = "nodejs";

// GET: Get single item details
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const denied = await requireCatalogOwner(auth.tenantId);
  if (denied) return denied;

  try {
    const { id } = await params;
    const itemId = Number(id);
    if (!/^\d+$/.test(id) || !validCatalogId(itemId)) {
      return NextResponse.json({ ok: false, error: "Invalid item ID" }, { status: 400 });
    }

    const item = await getStoreItemById(itemId, true);
    if (!item) {
      return NextResponse.json({ ok: false, error: "Item not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true, item });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/items/[id] GET] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to load item" }, { status: 500 });
  }
}

// PATCH: Update store item
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const denied = await requireCatalogOwner(auth.tenantId);
  if (denied) return denied;

  try {
    const { id } = await params;
    const itemId = Number(id);
    if (!/^\d+$/.test(id) || !validCatalogId(itemId)) {
      return NextResponse.json({ ok: false, error: "Invalid item ID" }, { status: 400 });
    }

    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body) || unsupportedCatalogReference(body) ||
        (body.categoryId !== undefined && !validCatalogId(body.categoryId))) {
      return NextResponse.json({ ok: false, error: 'Invalid or unverified catalog reference' }, { status: 400 });
    }

    if (body.itemType !== undefined && !isOrdinaryCatalogItemType(body.itemType)) {
      return NextResponse.json({ ok: false, code: 'ITEM_TYPE_NOT_SUPPORTED', error: 'Use Mystery Boxes administration for mystery boxes; select a valid item type.' }, { status: 400 });
    }
    const updateData: Record<string, unknown> = {};
    const allowedFields = [
      "categoryId", "code", "nameAr", "nameEn",
      "descriptionAr", "descriptionEn", "itemType",
      "priceCoins", "value", "serviceId", "productId",
      "minTierCode", "stockQuantity", "unlimitedStock",
      "expiresAfterDays", "imageUrl", "badgeText",
      "isFeatured", "isActive", "sortOrder",
    ];

    for (const field of allowedFields) {
      if (body[field] !== undefined) {
        updateData[field] = body[field];
      }
    }

    const item = await updateStoreItem(itemId, updateData, true);
    if (!item) {
      return NextResponse.json({ ok: false, error: "Item not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true, item });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/items/[id] PATCH] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to update item" }, { status: 500 });
  }
}

// DELETE: Soft delete store item
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const denied = await requireCatalogOwner(auth.tenantId);
  if (denied) return denied;

  try {
    const { id } = await params;
    const itemId = Number(id);
    if (!/^\d+$/.test(id) || !validCatalogId(itemId)) {
      return NextResponse.json({ ok: false, error: "Invalid item ID" }, { status: 400 });
    }

    const success = await deleteStoreItem(itemId, true);
    if (!success) {
      return NextResponse.json({ ok: false, error: "Item not found" }, { status: 404 });
    }

    return NextResponse.json({ ok: true, message: "Item deactivated successfully" });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/items/[id] DELETE] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to delete item" }, { status: 500 });
  }
}
