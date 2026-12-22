// @vitest-environment happy-dom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PosPage from './page';

/**
 * The cashier assistant launcher disappeared from the POS screen once already, and nothing failed:
 * the page had simply stopped mounting <CashierAssistantPanel />, so no test noticed. This renders
 * the page and fails if the launcher is no longer on it.
 *
 * The widgets the page composes are stubbed so the test is about the page's own composition (and
 * because several of them poll on their own timers). The launcher itself stays real.
 */

const stub = vi.hoisted(() => () => ({ default: () => null }));

vi.mock('@/components/pos/RecentInvoicesDrawer', stub);
vi.mock('@/components/pos/QuickActionsBar', stub);
vi.mock('@/components/pos/PaymentTransferModal', stub);
vi.mock('@/components/pos/QuickExpenseModal', stub);
vi.mock('@/components/pos/QuickIncomeModal', stub);
vi.mock('@/components/pos/QuickWhatsAppModal', stub);
vi.mock('@/components/pos/TipsModal', stub);
vi.mock('@/components/pos/CustomerSearch', stub);
vi.mock('@/components/pos/CustomerHistoryPanel', stub);
vi.mock('@/components/pos/QuickCustomerModal', stub);
vi.mock('@/components/pos/CompleteCustomerModal', stub);
vi.mock('@/components/pos/luxury/BarberCarousel', stub);
vi.mock('@/components/pos/luxury/ServiceCatalog', stub);
vi.mock('@/components/pos/luxury/PackagesSection', stub);
vi.mock('@/components/pos/luxury/ProductCatalog', stub);
vi.mock('@/components/pos/mobile/MobilePosHeader', stub);
vi.mock('@/components/pos/mobile/MobileInvoiceBar', stub);
vi.mock('@/components/pos/mobile/MobileInvoiceSheet', stub);
vi.mock('@/components/pos/PrintInvoiceModal', stub);
vi.mock('@/components/pos/ClientVouchersModal', stub);
vi.mock('@/components/pos/TeamAttendanceWidget', stub);
vi.mock('@/components/pos/BarberHandoffInbox', stub);
vi.mock('@/components/pos/AddonTransferInbox', stub);
vi.mock('@/components/session/DayRolloverModal', stub);
vi.mock('@/components/session/CloseDayModal', stub);
vi.mock('@/components/pos/PosInvoicePanel', () => ({
  default: () => null,
  PosInvoiceSaveActions: () => null,
}));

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

vi.mock('@/hooks/useCutClubVoucherPreview', () => ({
  useCutClubVoucherPreview: () => ({
    quote: null,
    busy: false,
    error: null,
    preview: async () => {},
    cancel: () => {},
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {} }),
  usePathname: () => '/income/pos',
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  // The page reads a few endpoints on mount. Nothing ever answers, so no response can drive a
  // re-render loop; the launcher renders before its status check returns.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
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
