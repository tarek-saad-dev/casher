import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

const mockQuery = vi.fn();

function makeRequest() {
  const chain = {
    input: vi.fn(() => chain),
    query: mockQuery,
  };
  return chain;
}

const mockPool = { request: vi.fn(() => makeRequest()) };

vi.mock('@/lib/db', () => ({
  getPool: vi.fn(async () => mockPool),
  sql: {
    Int: 'Int',
    Date: 'Date',
    Decimal: (p: number, s: number) => `Decimal(${p},${s})`,
    NVarChar: (n: number) => `NVarChar(${n})`,
  },
}));

import {
  feeResolutionDate,
  resolvePartnersManagementFee,
  resolvePartnersManagementFeeOrRule,
} from '@/lib/branch/partnerManagementFee';

beforeEach(() => {
  mockQuery.mockReset();
});

describe('management fee resolution', () => {
  it('reads the fee on the first day of the report month', () => {
    expect(feeResolutionDate(2026, 3)).toBe('2026-03-01');
    expect(feeResolutionDate(2026, 12)).toBe('2026-12-01');
  });

  it('uses a configured period when one covers the month', async () => {
    mockQuery.mockResolvedValueOnce({
      recordset: [
        {
          ManagementFeeID: 4,
          BranchID: 1,
          FeePercent: 7.5,
          EffectiveFrom: '2026-03-01',
          EffectiveTo: null,
          Notes: 'اتفقنا عليها',
        },
      ],
    });

    const result = await resolvePartnersManagementFee(1, 2026, 6);
    expect(result.source).toBe('configured');
    expect(result.feePercent).toBe(7.5);
    expect(result.periodId).toBe(4);
    expect(result.on).toBe('2026-06-01');
  });

  it('falls back to the built-in rule when no period covers the month', async () => {
    mockQuery.mockResolvedValueOnce({ recordset: [] });

    const may = await resolvePartnersManagementFee(1, 2026, 5);
    expect(may.source).toBe('rule');
    expect(may.feePercent).toBe(5);

    mockQuery.mockResolvedValueOnce({ recordset: [] });
    const december = await resolvePartnersManagementFee(1, 2026, 12);
    expect(december.source).toBe('rule');
    expect(december.feePercent).toBe(10);
  });

  it('falls back to the rule, and says so, when the table is not migrated yet', async () => {
    mockQuery.mockRejectedValueOnce(
      new Error("Invalid object name 'dbo.TblBranchPartnerManagementFee'."),
    );

    const result = await resolvePartnersManagementFee(3, 2026, 12);
    expect(result.source).toBe('rule');
    expect(result.feePercent).toBe(10);
    expect(result.note).toContain('جدول رسوم الإدارة غير موجود');
  });

  it('does not swallow a real database error', async () => {
    mockQuery.mockRejectedValueOnce(new Error('Login failed for user'));
    await expect(resolvePartnersManagementFee(1, 2026, 6)).rejects.toThrow('Login failed');
  });

  it('keeps the report alive when the fee lookup fails, and says the rule answered', async () => {
    mockQuery.mockRejectedValueOnce(new Error('Login failed for user'));
    const result = await resolvePartnersManagementFeeOrRule(1, 2026, 6);
    expect(result.source).toBe('rule');
    expect(result.feePercent).toBe(5);
    expect(result.note).toContain('تعذر قراءة جدول رسوم الإدارة');
  });
});
