import { NextResponse } from 'next/server';
import { resolveLegacyBootstrapTenantId } from '@/platform/tenant/legacyBootstrapSeam';

export async function requireMysteryBoxOwner(tenantId: string): Promise<NextResponse | null> {
  try {
    const owner = await resolveLegacyBootstrapTenantId('legacy-global-data');
    if (!owner || typeof tenantId !== 'string' || owner.toLowerCase() !== tenantId.toLowerCase()) {
      return NextResponse.json({ok:false,error:'غير موجود'}, {status:404});
    }
    return null;
  } catch {
    return NextResponse.json({ok:false,error:'Mystery box ownership unavailable'}, {status:503});
  }
}
export const validId = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2147483647;
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const money = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 99999999.99 &&
  Math.abs(v * 100 - Math.round(v * 100)) < 0.00001;
type Reward = { nameAr: string; nameEn: string; rewardValue: number; probabilityWeight: number };
export function validateNewBox(body: unknown): null | {
  code: string; nameAr: string; nameEn: string; categoryId: number; minTierId: number | null;
  priceCoins: number; isActive: boolean; rewards: Reward[];
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  // The existing admin UI creates coin-only boxes with a 100% probability total.
  // Do not silently accept other reward types, external references, or ignored fields.
  if (Object.keys(b).some(k => !['code','nameAr','nameEn','categoryId','minTierId','priceCoins','isActive','rewards'].includes(k))) return null;
  const categoryId = b.categoryId === undefined ? 1 : b.categoryId;
  const minTierId = b.minTierId ?? null;
  if (!text(b.code,50) || !text(b.nameAr,200) || !text(b.nameEn,200) ||
      !validId(categoryId) || (minTierId !== null && !validId(minTierId)) ||
      !money(b.priceCoins) || (b.isActive !== undefined && typeof b.isActive !== 'boolean') ||
      !Array.isArray(b.rewards) || b.rewards.length < 1 || b.rewards.length > 100) return null;
  const rewards: Reward[] = [];
  for (const row of b.rewards) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        Object.keys(row).some(k => !['nameAr','nameEn','rewardValue','probabilityWeight','rewardType','isActive'].includes(k)) ||
        (row.rewardType !== undefined && row.rewardType !== 'COINS') ||
        (row.isActive !== undefined && row.isActive !== true) ||
        !text(row.nameAr,200) || !text(row.nameEn,200) || !money(row.rewardValue) ||
        !Number.isInteger(row.probabilityWeight) || row.probabilityWeight <= 0 || row.probabilityWeight > 100) return null;
    rewards.push({nameAr:row.nameAr,nameEn:row.nameEn,rewardValue:row.rewardValue,probabilityWeight:row.probabilityWeight});
  }
  if (rewards.reduce((sum,r) => sum+r.probabilityWeight,0) !== 100) return null;
  return {code:b.code,nameAr:b.nameAr,nameEn:b.nameEn,categoryId,minTierId,priceCoins:b.priceCoins,
    isActive:b.isActive === true,rewards};
}
