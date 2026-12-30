/** Production source latch. No runtime environment or request can override this.
 * Isolated Vitest mocks this exact module in its test file only. */
export function cutScopedClaimsReleaseReady():boolean{return false;}
