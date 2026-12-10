import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  branch: vi.fn(), post: vi.fn(), access: vi.fn(),
}));
vi.mock('@/lib/api-auth', () => ({
  requirePageAccess: mocks.access, isAuthResult: () => true,
}));
vi.mock('@/lib/branch/context', () => ({
  requireBranchOperationAccess: mocks.branch,
}));
vi.mock('@/lib/services/employeeLedgerMonthlySalaryService', () => ({
  EmployeeLedgerMonthlySalaryError: class extends Error {},
  postMonthlySalaryEntitlements: mocks.post,
}));
import { POST } from '../route';

const body = { month: '2026-11', postingDate: '2026-11-30', dryRun: false, empId: 12 };
const request = (data: Record<string, unknown>) => new NextRequest('http://localhost/api/admin/hr/employee-ledger/monthly-salary/post', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ userId: 7 });
  mocks.branch.mockResolvedValue({ branchId: 3, branchName: 'Branch three' });
  mocks.post.mockResolvedValue({ success: true, dryRun: false });
});

describe('monthly salary reviewed branch assertion', () => {
  it('rejects a mismatched or invalid confirmation before any salary posting', async () => {
    for (const confirmedLedgerBranchId of [1, '3', null]) {
      const result = await POST(request({ ...body, confirmedLedgerBranchId }));
      expect(result.status).toBe(409);
    }
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('uses only the server session branch when confirmation matches', async () => {
    const result = await POST(request({ ...body, confirmedLedgerBranchId: 3 }));
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ branchId: 3, branchName: 'Branch three' });
    expect(mocks.post).toHaveBeenCalledWith({ month: body.month, postingDate: body.postingDate, empId: 12, branchId: 3, dryRun: false, createdByUserId: 7 });
  });

  it('still rejects branch ownership overrides and accepts existing clients without assertion', async () => {
    const forbidden = await POST(request({ ...body, branchId: 3, confirmedLedgerBranchId: 3 }));
    expect(forbidden.status).toBe(400);
    expect(mocks.post).not.toHaveBeenCalled();
    const legacy = await POST(request(body));
    expect(legacy.status).toBe(200);
    expect(mocks.post).toHaveBeenCalledTimes(1);
  });
});
