/**
 * The shift a write runs under.
 *
 * A write is a person's act. The bridge never opens a shift for itself: a shift belongs to a person,
 * and minting one for a service identity would put a fabricated shift into the branch's payroll and
 * treasury. So a write names its shift explicitly, and the bridge only accepts a shift that is open,
 * on the branch being written to, and belongs to the identity the token runs as.
 *
 * This is a guard, not an authorization: the route still runs its own checks, and the shift is the
 * same row the route would have resolved from a browser session.
 */
import 'server-only';
import { getUserOpenShiftForBranch } from '@/lib/branch/shiftSession';

export type ShiftGuardResult =
  | { readonly ok: true; readonly shiftMoveId: number }
  | { readonly ok: false; readonly code: string; readonly message: string };

export async function requireOwnOpenShift(input: {
  readonly userId: number;
  readonly branchId: number;
  readonly shiftMoveId: number;
}): Promise<ShiftGuardResult> {
  const shift = await getUserOpenShiftForBranch(input.userId, input.branchId);
  if (!shift) {
    return {
      ok: false,
      code: 'SHIFT_NOT_OPEN',
      message: 'No open shift for this identity on this branch; a write needs one',
    };
  }
  if (Number(shift.id) !== input.shiftMoveId) {
    return {
      ok: false,
      code: 'SHIFT_NOT_OWNED',
      message: 'The named shift is not this identity open shift on this branch',
    };
  }
  return { ok: true, shiftMoveId: input.shiftMoveId };
}
