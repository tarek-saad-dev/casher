type ScopeBranch = { branchId: number; branchCode: string };
export type GrowthViewScope = { key: string; branchId: number; branchCode: string };

/** No report is rendered or fetched during an unresolved branch/user transition. */
export function growthViewScope(
  userId: number | null | undefined, branch: ScopeBranch | null | undefined,
  switching: boolean,
): GrowthViewScope | null {
  if (switching || !Number.isSafeInteger(userId) || !userId || userId < 1 ||
      !branch || !Number.isSafeInteger(branch.branchId) || branch.branchId < 1 ||
      !branch.branchCode.trim()) return null;
  return { key: JSON.stringify([userId, branch.branchId, branch.branchCode]),
    branchId: branch.branchId, branchCode: branch.branchCode };
}

/** A mismatched response must not be displayed, including a late cookie switch. */
export function matchesGrowthViewScope(scope: GrowthViewScope, branch: unknown): boolean {
  if (!branch || typeof branch !== 'object') return false;
  const value = branch as { id?: unknown; code?: unknown };
  return value.id === scope.branchId && value.code === scope.branchCode;
}
