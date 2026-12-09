// ============================================
// GET /api/admin/store/items
// POST /api/admin/store/items
// Admin Store Items Management
// ============================================

import { NextRequest, NextResponse } from "next/server";
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import { requireCatalogOwner, validCatalogId, unsupportedCatalogReference, isOrdinaryCatalogItemType } from '../catalog-access';
import {
  getAllStoreItemsAdmin,
  createStoreItem,
} from "@/lib/store/store.service";

export const runtime = "nodejs";

// GET: List all store items (admin)
export async function GET(req: NextRequest) {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const denied = await requireCatalogOwner(auth.tenantId);
  if (denied) return denied;

  try {
    const { searchParams } = new URL(req.url);
    const filters = {
      isActive: searchParams.has("isActive")
        ? searchParams.get("isActive") === "true"
        : null,
      categoryId: searchParams.has("categoryId")
        ? parseInt(searchParams.get("categoryId")!, 10)
        : null,
      itemType: searchParams.get("itemType"),
      search: searchParams.get("search"),
    };

    if (filters.categoryId !== null && (!/^\d+$/.test(searchParams.get('categoryId')!) || !validCatalogId(filters.categoryId))) {
      return NextResponse.json({ ok: false, error: 'Invalid category ID' }, { status: 400 });
    }
    const items = await getAllStoreItemsAdmin(filters, true);

    return NextResponse.json({ ok: true, items });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/items GET] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to load items" }, { status: 500 });
  }
}

// POST: Create new store item
export async function POST(req: NextRequest) {
  const auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(auth)) return auth;
  const denied = await requireCatalogOwner(auth.tenantId);
  if (denied) return denied;

  try {
    const body = await req.json();

    if (!body || typeof body !== 'object' || Array.isArray(body) || !validCatalogId(body.categoryId) || unsupportedCatalogReference(body)) {
      return NextResponse.json({ ok: false, error: 'Valid global category required; unverified links are not supported' }, { status: 400 });
    }
    if (!isOrdinaryCatalogItemType(body.itemType)) {
      return NextResponse.json({ ok: false, code: 'ITEM_TYPE_NOT_SUPPORTED', error: 'Use Mystery Boxes administration for mystery boxes; select a valid item type.' }, { status: 400 });
    }
    // Validation
    if (!body.code || !body.nameAr || !body.nameEn || !body.itemType) {
      return NextResponse.json(
        { ok: false, error: "code, nameAr, nameEn, and itemType are required" },
        { status: 400 },
      );
    }
    if (typeof body.priceCoins !== "number" || body.priceCoins < 0) {
      return NextResponse.json(
        { ok: false, error: "priceCoins must be a non-negative number" },
        { status: 400 },
      );
    }

    const item = await createStoreItem({
      categoryId: body.categoryId,
      code: String(body.code),
      nameAr: String(body.nameAr),
      nameEn: String(body.nameEn),
      descriptionAr: body.descriptionAr ?? "",
      descriptionEn: body.descriptionEn ?? "",
      itemType: body.itemType,
      priceCoins: body.priceCoins,
      value: body.value ?? null,
      serviceId: body.serviceId ?? null,
      productId: body.productId ?? null,
      minTierCode: body.minTierCode ?? null,
      stockQuantity: body.stockQuantity ?? null,
      unlimitedStock: body.unlimitedStock ?? false,
      expiresAfterDays: body.expiresAfterDays ?? null,
      imageUrl: body.imageUrl ?? null,
      badgeText: body.badgeText ?? null,
      isFeatured: body.isFeatured ?? false,
      isActive: body.isActive ?? true,
      sortOrder: body.sortOrder ?? 0,
    }, true);

    return NextResponse.json({ ok: true, item });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/items POST] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to create item" }, { status: 500 });
  }
}
