/**
 * Treasury / Daily Closing Types
 * For end-of-day treasury management and reconciliation
 */

export interface TreasurySummary {
  totalInflow: number;
  totalOutflow: number;
  grandNet: number;
  cashNet: number;
  transactionCount: number;
  topPaymentMethod: string | null;
}

export interface PaymentMethodBreakdown {
  paymentMethodId: number | null;
  paymentMethodKey: string; // "unassigned" when paymentMethodId is null, else String(paymentMethodId)
  paymentMethodName: string | null;
  inflow: number;
  outflow: number;
  net: number;
  transactionCount: number;
  percentageOfTotal: number;
  salesInflow: number;
  incomeInflow: number;
  inflowCount?: number;
}

export interface TreasuryFilters {
  newDay: string | null;
  dayDate: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  shiftMoveId: number | null;
  shiftName: string | null;
  userId: number | null;
  userName: string | null;
}

export type DailyTreasuryData = {
  summary: TreasurySummary;
  /** Month-start resource projection only; never modifies cash or revenue. */
  monthlyEmployeeFundingOpening?: import('@/lib/hr/employeeMonthCarryover').EmployeeFundingOpening | null;
  /** Daily display only; complete paired tender transfers omitted from both sides. */
  movementTotals?: { totalInflow: number; totalOutflow: number; internalTransferAmount: number };
  paymentMethods: PaymentMethodBreakdown[];
  filters: TreasuryFilters;
  /** Undefined: not requested. Null: details could not reconcile to the existing card. */
  incomeSources?: import('@/lib/treasury/incomeBreakdown').TreasuryIncomeItem[] | null;
  professionalIncomeSources?: import('@/lib/treasury/incomeBreakdown').TreasuryIncomeItem[];
} & Partial<import('@/lib/types/financial-report-classification').FinancialReportClassificationPayload>;

export interface TreasuryMovement {
  id: number;
  invId: number | null;
  invType: string | null;
  invDate: string;
  invTime: string;
  paymentMethodId: number | null;
  paymentMethodName: string | null;
  inOut: 'in' | 'out';
  amount: number;
  shiftMoveId: number | null;
  shiftName: string | null;
  userId: number | null;
  userName: string | null;
  notes: string | null;
  catName?: string | null;
  internalTransfer?: {
    reference: number;
    outgoingMovementId: number;
    incomingMovementId: number;
    sourcePaymentMethodName: string;
    destinationPaymentMethodName: string;
  };
  unverifiedInternalTransfer?: boolean;
}

export interface TreasuryMovementsResponse {
  movements: TreasuryMovement[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface CurrentDayShift {
  currentDay: {
    id: number;
    newDay: string;
    dayDate: string;
    isOpen: boolean;
  } | null;
  currentShift: {
    shiftMoveId: number;
    shiftName: string;
    userName: string;
    startDate: string;
  } | null;
}

export interface ReconciliationInput {
  paymentMethodId: number | null;
  systemAmount: number;
  countedAmount: number;
  notes?: string;
}

export interface ReconciliationRequest {
  newDay: string;
  shiftMoveId?: number;
  reconciliations: ReconciliationInput[];
}

export interface ShiftReconciliationRequest {
  shiftMoveId: number;
  reconciliations: ReconciliationInput[];
  reason?: string;
}

export type VarianceStatus = 'acceptable' | 'warning' | 'critical';

export interface ReconciliationVariance {
  paymentMethodId: number | null;
  paymentMethodName: string;
  variance: number;
  variancePercentage: number;
  status: VarianceStatus;
}

export interface ReconciliationResponse {
  success: boolean;
  reconciliationIds: number[];
  variances: ReconciliationVariance[];
  message: string;
}

export interface ReconciliationRecord {
  id: number;
  newDay: string;
  dayDate: string;
  shiftMoveId: number | null;
  shiftName: string | null;
  paymentMethodId: number;
  paymentMethodName: string;
  systemAmount: number;
  countedAmount: number;
  varianceAmount: number;
  variancePercentage: number;
  status: VarianceStatus;
  notes: string | null;
  closedByUserId: number;
  closedByUserName: string;
  /** Real closing timestamp when the legacy table stores one; otherwise unavailable. */
  closedAt: string | null;
}

export interface ReconciliationHistoryResponse {
  reconciliations: ReconciliationRecord[];
}

export interface DayOption {
  newDay: string;
  dayDate: string;
  label: string;
  isOpen: boolean;
}

export interface ShiftOption {
  shiftMoveId: number;
  shiftName: string;
  userName: string;
  label: string;
}

export interface UserOption {
  userId: number;
  userName: string;
}

// ─── Period Summary (multi-day aggregated table) ────────────────────────────

export interface PeriodPaymentMethod {
  id: number;
  name: string;
}

export interface PeriodDayRow {
  date: string;
  totalIncome: number;
  totalExpense: number;
  netTotal: number;
  transactionsCount: number;
  status: 'open' | 'closed' | 'unknown';
  paymentTotals: Record<string, number>;
  monthToDateIncome: number;
  monthToDateExpense: number;
  monthToDateNetTotal: number;
  monthToDatePaymentTotals: Record<string, number>;
}

export interface PeriodSummary {
  totalIncome: number;
  incomeBreakdown?: import('@/lib/treasury/incomeBreakdown').TreasuryIncomeBreakdown;
  totalExpense: number;
  netTotal: number;
  totalByPaymentMethod: Record<string, number>;
  daysCount: number;
  transactionsCount: number;
}

export interface TreasuryPeriodSummaryResponse {
  paymentMethods: PeriodPaymentMethod[];
  summary: PeriodSummary;
  days: PeriodDayRow[];
  users: { userId: number; userName: string }[];
}
