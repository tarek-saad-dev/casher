import { NextResponse } from 'next/server';
import { TREASURY_BRANCH_MISMATCH, TREASURY_BRANCH_MISMATCH_MESSAGE } from './expectedBranch';

/** An optional assertion of the viewed branch; never a source of branch authority or scope. */
export function rejectUnexpectedTreasuryBranch(params: URLSearchParams, signedBranchId: number): NextResponse | null {
  const expected = params.getAll('expectedBranchId');
  if (expected.length === 0 || (expected.length === 1 && expected[0] === String(signedBranchId))) return null;
  return NextResponse.json({ error: TREASURY_BRANCH_MISMATCH_MESSAGE, code: TREASURY_BRANCH_MISMATCH }, {
    status: 409, headers: { 'Cache-Control': 'private, no-store' },
  });
}
