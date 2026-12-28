export type BranchStock = { branchId: number; onHand: number; holds: Record<string, number>; available: number };
export type RetailProduct = {
  proId: number; name: string; brand: string | null; imageUrl: string | null; catName: string | null; price: number; cost: number;
  active: boolean; listedIn: number | null; sellableOnline: boolean | null; branches: BranchStock[];
};
export type ListingRow = { id: number; slug: string; titleAr: string; titleEn: string | null; brand: string | null; categoryKey: string; status: string; sortOrder: number; sizes: number; media: number };
export type AdminView = { ok: boolean; enabled: boolean; branches: Array<{ id: number; name: string }>; branchIds: number[]; listings: ListingRow[]; retailProducts: RetailProduct[]; error?: string };
