// ============================================
// GET /api/admin/store/items
// POST /api/admin/store/items
// Admin Store Items Management
// ============================================

import { NextRequest, NextResponse } from "next/server";
import { isAuthResult, requirePageAccess } from '@/lib/api-auth';
import {
  getAllStoreItemsAdmin,
  createStoreItem,
} from "@/lib/store/store.service";
import { rewardPricingV2Enabled, websiteRewardProblem } from "@/lib/cut-club/rewardPricingV2";
import { mysteryBoxAdminEnabled } from "@/lib/cut-club/mysteryBox";

export const runtime = "nodejs";

// GET: List all store items (admin)
export async function GET(req: NextRequest) {
  const __auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(__auth)) return __auth;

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

    const items = await getAllStoreItemsAdmin(filters);

    // The admin form shows the gems price and the discount-on-a-service fields only while rewards v2 is on.
    return NextResponse.json({ ok: true, items, pricingV2Enabled: rewardPricingV2Enabled(), prizeOnlyRewardsEnabled: mysteryBoxAdminEnabled() });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/items GET] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to load items" }, { status: 500 });
  }
}

// POST: Create new store item
export async function POST(req: NextRequest) {
  const __auth = await requirePageAccess('/admin/cut-club');
  if (!isAuthResult(__auth)) return __auth;

  try {
    const body = await req.json();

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

    const v2 = rewardPricingV2Enabled();
    if (body.priceGems !== undefined && !v2) {
      return NextResponse.json({ ok: false, error: "سعر الجواهر لسه مش متفعّل" }, { status: 400 });
    }
    const priceGems = v2 ? (body.priceGems ?? 0) : 0;
    if (v2) {
      // A reward the website sells must be one the cashier can apply: a real service, a price, a whole percent.
      const problem = websiteRewardProblem({
        itemType: body.itemType, value: body.value ?? null, serviceId: body.serviceId ?? null,
        priceCoins: body.priceCoins, priceGems,
      }, { allowPrizeOnly: mysteryBoxAdminEnabled() });
      if (problem) return NextResponse.json({ ok: false, error: problem }, { status: 400 });
    }

    const item = await createStoreItem({
      categoryId: body.categoryId ?? 1,
      code: String(body.code),
      nameAr: String(body.nameAr),
      nameEn: String(body.nameEn),
      descriptionAr: body.descriptionAr ?? "",
      descriptionEn: body.descriptionEn ?? "",
      itemType: body.itemType,
      priceCoins: body.priceCoins,
      priceGems,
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
    });

    return NextResponse.json({ ok: true, item });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[admin/store/items POST] error:", message);
    return NextResponse.json({ ok: false, error: "Failed to create item" }, { status: 500 });
  }
}
