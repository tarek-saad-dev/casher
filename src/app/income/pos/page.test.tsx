// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PosPage from './page';

/**
 * The cashier assistant launcher disappeared from the POS screen once already, and nothing failed:
 * the page had simply stopped mounting <CashierAssistantPanel />, so no test noticed. This renders
 * the page the way the other page tests do and fails if the launcher is no longer on it.
 */

const branch = { branchId: 4, branchCode: 'GLEEM', branchName: 'جليم', shortName: 'جليم' };

vi.mock('@/hooks/useSession', () => ({
  useSession: () => ({
    user: null,
    day: null,
    shift: {
      ID: 1,
      UserID: 1,
      UserName: 'Cashier',
      ShiftID: 1,
      ShiftName: 'Morning',
      StartTime: '2026-12-22T09:00:00',
    },
    permissions: [],
    loading: false,
    error: null,
    isAuthenticated: true,
    hasActiveDay: true,
    hasActiveShift: true,
    hasOpenShift: true,
    viewMatchesOperational: true,
    defaultShiftId: 1,
    activeBranch: branch,
    viewBranch: branch,
    operationalBranch: branch,
    branches: [],
    access: null,
    revision: '1',
    stale: false,
    needsRollover: false,
    expectedBusinessDate: null,
    reconciliationError: null,
    operational: null,
    refresh: async () => null,
    logout: async () => {},
    setUser: () => {},
    openMyShift: async () => {},
    closeMyShift: async () => {},
    handoffMyShift: async () => {},
  }),
}));

vi.mock('@/components/session/ShiftOperationalGateProvider', () => ({
  useShiftOperationalGate: () => ({ ensureShiftWrite: () => true, activeGate: null }),
}));

vi.mock('@/hooks/useDayRollover', () => ({
  useDayRollover: () => ({
    showModal: false,
    openDayDate: null,
    todayDate: null,
    openShifts: [],
    dismiss: () => {},
    skip: () => {},
    resolved: () => {},
    recheck: () => {},
  }),
}));

vi.mock('@/hooks/useTeamAttendance', () => ({
  useTeamAttendance: () => ({
    team: [],
    date: '2026-12-22',
    loading: false,
    error: '',
    attendanceMap: new Map(),
    refresh: () => {},
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {} }),
  usePathname: () => '/income/pos',
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  // The page and its widgets read a handful of endpoints on mount; empty payloads keep it inert.
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('POS page', () => {
  it('renders the cashier assistant launcher', () => {
    render(<PosPage />);

    const launcher = screen.queryByRole('button', { name: 'مساعد الكاشير' });
    expect(launcher).not.toBeNull();
  });
});
