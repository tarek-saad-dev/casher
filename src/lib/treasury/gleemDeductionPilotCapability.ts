/** Precursor only; not called by a route or runtime writer. */
export type VerifiedPilotScope = Readonly<{ tenantId: string; branchId: number }>;
type LocationEvidence = Readonly<{ tenantId: string; tenantCode: string; branchId: number; branchCode: string;
  activeTenant: boolean; activeLocation: boolean }>;

/** Caller must provide only authenticated session scope and authoritative catalog rows. */
export function gleemDeductionPilotCapability(scope: VerifiedPilotScope | null, matchingLocations: readonly LocationEvidence[],
  options: Readonly<{ enabled?: boolean; proofSchemaReady?: boolean }> = {}): boolean {
  if (options.enabled !== true || options.proofSchemaReady !== true || !scope || !scope.tenantId
    || !Number.isSafeInteger(scope.branchId) || scope.branchId <= 0) return false;
  if (matchingLocations.length !== 1) return false;
  const location = matchingLocations[0];
  return location.tenantId === scope.tenantId && location.branchId === scope.branchId
    && location.tenantCode === 'CASHER_BOOT' && location.branchCode === 'GLEEM'
    && location.activeTenant && location.activeLocation;
}
