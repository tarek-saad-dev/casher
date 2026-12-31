import 'server-only';

import { getMonthDateRange, roundMoney } from '@/lib/reportMonthUtils';
import type { PartnersMonthlyReportResponse } from '@/lib/types/partners-report';
import {
  getEmployeeActualInvoiceRevenueByEmployee,
  getEmployeeJobById,
  getEmployeeNamesById,
  getEmployeeServicesRevenue,
  getEmployeeServicesRevenueByEmployee,
  isBarberOrServiceWorker,
} from '@/lib/services/employeeServicesReportService';
import {
  getMonthlyEmployeeAdvances,
  getMonthlyExpensesByCategory,
} from '@/lib/services/monthlyExpensesReportService';
import {getUnifiedPartnerProjectionProofDraft} from '@/lib/reports/unifiedPartnerReportProofDraft';
import {projectUnifiedPartnerBucketsDraft,type UnifiedPartnerProjectionProof} from '@/lib/reports/unifiedPartnerProjectionMapperDraft';
import { getPartnerProductAllocationEvidence,type PartnerProductEvidence } from '@/lib/services/partnerProductAllocationEvidence';
import { removePartnerProductCash } from '@/lib/reports/partnerProductProjection';
import { ordinaryPartnerWithdrawalsAfterProductAllocation } from '@/lib/services/productTargetPayoutAllocationService';
import { getEmployeeLedgerSummary } from '@/lib/services/employeeLedgerService';
import { getPartnerEntitlementEvidence } from '@/lib/services/partnerEntitlementEvidenceService';
import { projectPartnerEntitlement, useHistoricalPartnerSalaryDisplay, historicalPartnerSalaryDisplay } from '@/lib/reports/partnerEmployeeEntitlement';
import {
  computeEmployeeWithdrawalBuckets,
  computePartnersAdvanceExcess,
} from '@/lib/hr/employee-withdrawal-buckets';
import {
  applyEmployeePartnerOverride,
  displayEmployeeOverride,
  getEmployeePartnerOverrideFromMap,
  getOverrideEmployeeIdsFromMap,
  isBarberJob,
  summarizeStoredPartnerOverridePeriods,
  type StoredPartnerOverridePeriod,
  type EmployeeMonthlyOverride,
  type PartnersOverridesMap,
} from '@/lib/reports/partnersEmployeeOverrides';
import { loadPartnersEmployeeOverridesForBranch, partnersOverridesRevision } from '@/lib/reports/partnersEmployeeOverridesStore';
import { filterOperatingExpenseCategories } from '@/lib/reports/partnersExpenseCategories';
import { isFinancialReportClassificationEnabled } from '@/lib/accounting/financialReportFlags';
import { maybeBuildClassificationPayload } from '@/lib/accounting/financialReportClassificationService';
import { getBranchById } from '@/lib/branch/repository';
import { getEffectiveBranchPartnerShares, toPartnerPercentageList } from '@/lib/branch/partnerShares';
import { sumStoreOtherBusinessIncomeForMonth } from '@/lib/services/storeIncomeService';
import { resolveLegacyBranchTenantId } from '@/platform/masterData/tenantScope';

export type PartnersEmployeeControlLive = {
  shopRevenue: number | null;
  salaryAndTarget: number;
  advanceExcess: number;
  ledgerSalary: number;
  ledgerTarget: number;
};

export type PartnersEmployeeControlRow = {
  employeeId: number;
  employeeName: string;
  isServiceWorker: boolean;
  isBarber: boolean;
  live: PartnersEmployeeControlLive;
  override: EmployeeMonthlyOverride | null;
};

export type PartnersReportNumbersMode = 'controlled' | 'live';

export type BuildPartnersMonthlyReportOptions = {
  /**
   * `controlled` (default): apply stored employee overrides + applicable standing barber −10%.
   * `live`: system numbers only — no override file, no barber discount.
   */
  numbersMode?: PartnersReportNumbersMode;
};

export async function buildPartnersMonthlyReport(
  year: number,
  month: number,
  branchId: number,
  options?: BuildPartnersMonthlyReportOptions,
): Promise<PartnersMonthlyReportResponse> {
  const numbersMode: PartnersReportNumbersMode = options?.numbersMode ?? 'controlled';
  const period = getMonthDateRange(year, month);
  const ledgerMonth = `${year}-${String(month).padStart(2, '0')}`;

  const branch = await getBranchById(branchId);
  if (!branch) {
    throw new Error('الفرع غير موجود');
  }
  const tenantId = await resolveLegacyBranchTenantId(branchId);
  const [
    totalRevenue,
    revenueByEmployee,
    actualRevenueByEmployee,
    employeeJobs,
    employeeNames,
    expensesData,
    rawAdvanceRows,
    partnerOverrides,
    ledgerSummary,
    partnerShares,
    productEvidence,
  ] = await Promise.all([
    getEmployeeServicesRevenue(year, month, branchId),
    getEmployeeServicesRevenueByEmployee(year, month, branchId),
    getEmployeeActualInvoiceRevenueByEmployee(year, month, branchId),
    getEmployeeJobById(branchId),
    getEmployeeNamesById(branchId),
    getMonthlyExpensesByCategory(year, month, branchId),
    getMonthlyEmployeeAdvances(year, month, branchId),
    numbersMode === 'controlled'
      ? loadPartnersEmployeeOverridesForBranch(branch.branchId, branch.branchCode)
      : Promise.resolve({} as PartnersOverridesMap),
    getEmployeeLedgerSummary(ledgerMonth, branchId, { tenantId }),
    getEffectiveBranchPartnerShares(branchId, period.endDate),
    getPartnerProductAllocationEvidence(tenantId,branchId,ledgerMonth),
  ]);

  const rawExpenseCategories = expensesData.categories.map((cat) => ({
    categoryId: cat.ExpINID ?? null,
    categoryName: cat.CatName,
    transactionCount: cat.Count,
    totalAmount: roundMoney(cat.Amount),
  }));

  const {totalExpenses,categories:companyCategories,advances:advanceRows}=removePartnerProductCash(expensesData.totalExpenses,rawExpenseCategories,rawAdvanceRows,productEvidence);
  const companyTotalEmployeeAdvances=roundMoney(advanceRows.reduce((sum,row)=>sum+row.totalAdvance,0));
  const {
    operatingCategories,
    operatingExpenses,
    excludedEmployeeSettlementExpenses,
  } = filterOperatingExpenseCategories(companyCategories, totalExpenses);

  const expensesByCategory = operatingCategories;

  const revenueDetails = revenueByEmployee.map((row) => ({
    employeeId: row.employeeId,
    employeeName: row.employeeName,
    serviceRevenue: row.serviceRevenue,
    totalRevenue: row.totalRevenue,
    transactionCount: row.transactionCount,
    invoiceCount: row.invoiceCount,
    percentage: totalRevenue > 0 ? roundMoney((row.totalRevenue / totalRevenue) * 100) : 0,
  }));

  const employeeAdvances = advanceRows.map((row) => ({
    employeeId: row.employeeId,
    employeeName: row.employeeName,
    transactionCount: row.transactionCount,
    totalAdvance: row.totalAdvance,
    percentage: companyTotalEmployeeAdvances > 0
      ? roundMoney((row.totalAdvance / companyTotalEmployeeAdvances) * 100)
      : 0,
  }));

  const unifiedPartnerProof=await getUnifiedPartnerProjectionProofDraft(tenantId,branchId,ledgerMonth,ledgerSummary.employees.map(e=>e.empId));
  const { employeeSummary: legacyEmployeeSummary } = mapPartnersEmployeeRows({
    year,
    month,
    actualRevenueByEmployee,
    advanceRows,
    employeeJobs,
    employeeNames,
    ledgerSummaryEmployees: ledgerSummary.employees,
    partnerOverrides,
    productEvidence,
    unifiedPartnerProof,
    numbersMode,
    reportScope: { tenantId, branchId: branch.branchId, branchCode: branch.branchCode },
  });

  const entitlementEvidence = await getPartnerEntitlementEvidence({
    tenantId, branchId, payrollMonth: ledgerMonth, start: period.startDate, end: period.endDate,
    includeCash: numbersMode === 'live',
  });
  const historicalSalaryDisplay = useHistoricalPartnerSalaryDisplay({year,month,branchId:branch.branchId,branchCode:branch.branchCode});
  const employeeSummary = legacyEmployeeSummary.map(row => ({
    ...row,
    ...historicalPartnerSalaryDisplay(row,historicalSalaryDisplay),
    entitlement: projectPartnerEntitlement({
      gross: row.salaryAndTarget,
      evidence: entitlementEvidence.get(row.employeeId) ?? { deductions: 0, verifiedPeriodWithdrawals: null },
      basis: numbersMode === 'live' ? 'ledger' : 'controlled',
    }),
  }));

  const employeeSummaryTotals = {
    ...(historicalSalaryDisplay ? { historicalTotalSalaryAndTarget: roundMoney(legacyEmployeeSummary.reduce((sum,row)=>sum+row.salaryAndTarget,0)) } : {}),
    ...(numbersMode === 'live' ? { totalEntitlementDeductions: employeeSummary.some(row => row.entitlement.net === null) ? null : roundMoney(employeeSummary.reduce((sum, row) => sum + (row.entitlement.basis === 'ledger' ? (row.entitlement.deductions ?? 0) : 0), 0)) } : {}),
    totalNetEntitlement: employeeSummary.some(row => row.entitlement.net === null) ? null : roundMoney(employeeSummary.reduce((sum, row) => sum + (row.entitlement.net ?? 0), 0)),
    totalShopRevenue: roundMoney(
      employeeSummary.reduce((sum, row) => sum + (row.shopRevenue ?? 0), 0)
    ),
    totalPaidSalaryAndAdvances: roundMoney(
      employeeSummary.reduce((sum, row) => sum + row.paidSalaryAndAdvances, 0)
    ),
    totalSalaryAndTarget: roundMoney(
      employeeSummary.reduce((sum, row) => sum + row.salaryAndTarget, 0)
    ),
    totalAdvanceExcess: roundMoney(
      employeeSummary.reduce((sum, row) => sum + row.advanceExcess, 0)
    ),
  };

  // Partners report revenue must follow employee «دخل للمحل» after overrides
  // (barber −10%, static/percent rules, etc.) — not the raw services total.
  // Store «إيراد آخر للمحل» (EmpID NULL) is added once: into legacy operatingNet here,
  // and via otherBusinessIncome on the classified path (not into salesRevenueOverride).
  const partnersShopRevenue = employeeSummaryTotals.totalShopRevenue;
  const storeOtherBusinessIncome = await sumStoreOtherBusinessIncomeForMonth(
    year,
    month,
    branchId,
  );
  const totalEmployeeAdvances = employeeSummaryTotals.totalPaidSalaryAndAdvances;
  const legacyTotalRevenue = roundMoney(partnersShopRevenue + storeOtherBusinessIncome);
  const operatingNet = roundMoney(
    legacyTotalRevenue - totalEmployeeAdvances - operatingExpenses
  );
  const operatingNetExplanation =
    storeOtherBusinessIncome > 0
      ? 'بعد خصم الرواتب والسلف من قسم الموظفين ومصروفات التشغيل الأخرى، مع إضافة إيراد آخر للمحل (غير مربوط بموظف)'
      : 'بعد خصم الرواتب والسلف من قسم الموظفين ومصروفات التشغيل الأخرى بعد استبعاد سلف وتارجت الموظفين';

  const partners = toPartnerPercentageList(partnerShares);

  const baseReport = {
    period,
    partners,
    summary: {
      totalRevenue: legacyTotalRevenue,
      totalExpenses,
      operatingExpenses,
      excludedEmployeeSettlementExpenses,
      totalEmployeeAdvances,
      advancesIncludedInExpenses: false,
      operatingNet,
      operatingNetExplanation,
      storeOtherBusinessIncome,
    },
    revenueDetails,
    expensesByCategory,
    employeeAdvances,
    employeeSummary,
    employeeSummaryTotals,
    metadata: {
      generatedAt: new Date().toISOString(),
    },
  };

  if (!isFinancialReportClassificationEnabled()) {
    return baseReport;
  }

  const classification = await maybeBuildClassificationPayload({
    year,
    month,
    branchId,
    // Invoice shop revenue only — store otherBusinessIncome comes from CashMove classification.
    companyReport: true,
    productCashSlices:productEvidence?.cashSlices,
    salesRevenueOverride: partnersShopRevenue,
    legacyTotals: {
      totalRevenue: legacyTotalRevenue,
      totalExpenses,
      operatingExpenses,
      operatingNet,
      storeOtherBusinessIncome,
    },
  });

  const cleanNetProfit = classification.classifiedTotals?.cleanNetProfit ?? operatingNet;

  return {
    ...baseReport,
    ...classification,
    classifiedPartnerSplit: {
      cleanNetProfit,
      legacyOperatingNet: operatingNet,
      explanation:
        'تم احتساب صافي الربح بعد استبعاد السلف وصرف المستحقات وحركات الموظفين غير الربحية، وإضافة تكلفة الرواتب من دفتر الموظفين، مع احتساب إيراد آخر للمحل مرة واحدة فقط.',
    },
  };
}

export async function buildPartnersEmployeeControlSheet(
  year: number,
  month: number,
  branchId: number,
): Promise<{
  branchId: number;
  branchCode: string;
  branchName: string;
  employees: PartnersEmployeeControlRow[];
  overridesRevision: string;
  storedOverridePeriods?: StoredPartnerOverridePeriod[];
}> {
  const ledgerMonth = `${year}-${String(month).padStart(2, '0')}`;
  const branch = await getBranchById(branchId);
  if (!branch) {
    throw new Error('الفرع غير موجود');
  }
  const tenantId = await resolveLegacyBranchTenantId(branchId);

  const [
    actualRevenueByEmployee,
    employeeJobs,
    employeeNames,
    advanceRows,
    partnerOverrides,
    ledgerSummary,
    productEvidence,
  ] = await Promise.all([
    getEmployeeActualInvoiceRevenueByEmployee(year, month, branchId),
    getEmployeeJobById(branchId),
    getEmployeeNamesById(branchId),
    getMonthlyEmployeeAdvances(year, month, branchId),
    loadPartnersEmployeeOverridesForBranch(branch.branchId, branch.branchCode),
    getEmployeeLedgerSummary(ledgerMonth, branchId, { tenantId }),
    getPartnerProductAllocationEvidence(tenantId,branchId,ledgerMonth),
  ]);

  const unifiedPartnerProof=await getUnifiedPartnerProjectionProofDraft(tenantId,branchId,ledgerMonth,ledgerSummary.employees.map(e=>e.empId));
  const reportScope = { tenantId, branchId: branch.branchId, branchCode: branch.branchCode };
  const { controlRows } = mapPartnersEmployeeRows({
    year,
    month,
    actualRevenueByEmployee,
    advanceRows,
    employeeJobs,
    employeeNames,
    ledgerSummaryEmployees: ledgerSummary.employees,
    partnerOverrides,
    productEvidence,
    unifiedPartnerProof,
    numbersMode: 'controlled',
    reportScope,
  });

  return {
    branchId: branch.branchId,
    branchCode: branch.branchCode,
    branchName: branch.branchName,
    employees: controlRows,
    overridesRevision: partnersOverridesRevision(partnerOverrides, ledgerMonth),
    ...(isCanonicalCutBranch(reportScope) ? { storedOverridePeriods: summarizeStoredPartnerOverridePeriods(partnerOverrides) } : {}),
  };
}

type PartnerAdjustmentScope = { tenantId: string; branchId: number; branchCode: string };

/**
 * Owner policy: both of CUT's existing branches start from system revenue in
 * every month, not the legacy automatic barber discount. Require the configured CUT identity
 * and the authoritative active tenant/branch mapping already resolved by both
 * callers. No persisted override, underlying ledger or other tenant is rewritten.
 * This is separate from partner management fee settings.
 */
function isCanonicalCutBranch(scope?: PartnerAdjustmentScope): boolean {
  const cutTenant = process.env.CUT_CLUB_AUTH_TENANT_ID;
  return !!scope && !!cutTenant &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cutTenant) &&
    scope.tenantId.toLowerCase() === cutTenant.toLowerCase() &&
    ((scope.branchId === 1 && scope.branchCode === 'GLEEM') ||
     (scope.branchId === 3 && scope.branchCode === 'CAMP_CAESAR'));
}

/** Exported for unit tests: builds partners employee account rows from month inputs + ledger. */
export function mapPartnersEmployeeRows(input: {
  year: number;
  month: number;
  actualRevenueByEmployee: Array<{
    employeeId: number;
    employeeName: string;
    actualInvoiceRevenue: number;
  }>;
  advanceRows: Array<{ employeeId: number; employeeName: string; totalAdvance: number }>;
  employeeJobs: Map<number, string>;
  employeeNames: Map<number, string>;
  ledgerSummaryEmployees: Array<{
    empId: number;
    empName: string;
    salaryCredits: number;
    targetCredits: number;
    advanceDebits: number;
    payoutDebits: number;
    fundingCredits: number;
    settlementCredits?: number;
    settlementDebits?: number;
    productClaimSettlementCredits?:number;
    productClaimSettlementDebits?:number;
  }>;
  partnerOverrides: PartnersOverridesMap;
  productEvidence?:PartnerProductEvidence;
  unifiedPartnerProof?:ReadonlyMap<number,UnifiedPartnerProjectionProof>;
  numbersMode?: PartnersReportNumbersMode;
  reportScope?: PartnerAdjustmentScope;
}) {
  const {
    year,
    month,
    actualRevenueByEmployee,
    advanceRows,
    employeeJobs,
    employeeNames,
    ledgerSummaryEmployees,
    partnerOverrides,
    productEvidence,
    unifiedPartnerProof,
    numbersMode = 'controlled',
  } = input;
  const useLiveNumbers = numbersMode === 'live';
  const standingBarberDiscount = !useLiveNumbers && !isCanonicalCutBranch(input.reportScope);

  const actualRevenueById = new Map(
    actualRevenueByEmployee.map((row) => [row.employeeId, row])
  );
  const advancesById = new Map(advanceRows.map((row) => [row.employeeId, row]));
  const ledgerById = new Map(ledgerSummaryEmployees.map((row) => [row.empId, row]));
  const productByEmployee=new Map(productEvidence?.employees.map(row=>[row.employeeId,row])??[]);
  const productSettlements=new Map(productEvidence?.settlements?.map(row=>[row.employeeId,row])??[]);
  const ledgerActiveEmployeeIds = ledgerSummaryEmployees
    .filter(
      (row) =>
        row.salaryCredits > 0 ||
        row.targetCredits > 0 ||
        row.advanceDebits > 0 ||
        row.payoutDebits > 0
    )
    .map((row) => row.empId);
  const employeeIds = new Set<number>([
    ...actualRevenueByEmployee.map((row) => row.employeeId),
    ...advanceRows.map((row) => row.employeeId),
    ...getOverrideEmployeeIdsFromMap(partnerOverrides, year, month),
    ...ledgerActiveEmployeeIds,
  ]);

  const rows = [...employeeIds].map((employeeId) => {
    const actual = actualRevenueById.get(employeeId);
    const advance = advancesById.get(employeeId);
    const job = employeeJobs.get(employeeId) ?? '';
    const calculatedActualRevenue = actual?.actualInvoiceRevenue ?? 0;
    const calculatedPaid = roundMoney(advance?.totalAdvance ?? 0);
    const isBarber = isBarberJob(job);
    const isServiceWorker =
      isBarberOrServiceWorker(job) || calculatedActualRevenue > 0;

    const baseShopRevenue = isServiceWorker
      ? roundMoney(calculatedActualRevenue)
      : null;

    const ledger = ledgerById.get(employeeId);
    const ledgerSalary = roundMoney(ledger?.salaryCredits ?? 0);
    let ledgerTarget = roundMoney(ledger?.targetCredits ?? 0);
    let liveSalaryAndTarget = roundMoney(ledgerSalary + ledgerTarget);
    const fundingCredits = roundMoney(ledger?.fundingCredits ?? 0);
    const allocation=productByEmployee.get(employeeId);
    let ordinary=allocation?ordinaryPartnerWithdrawalsAfterProductAllocation({advanceDebits:ledger?.advanceDebits??0,payoutDebits:ledger?.payoutDebits??0,allocatedAdvanceMinor:allocation.allocatedAdvanceMinor,allocatedPayoutMinor:allocation.allocatedPayoutMinor}):{advanceDebits:ledger?.advanceDebits??0,payoutDebits:ledger?.payoutDebits??0};
    const typedSettlement=productSettlements.get(employeeId);
    const productSettlementCredits=typedSettlement?.productClaimSettlementCredits??0;
    const productSettlementDebits=typedSettlement?.productClaimSettlementDebits??0;
    if(roundMoney(ledger?.productClaimSettlementCredits??0)!==productSettlementCredits||
       roundMoney(ledger?.productClaimSettlementDebits??0)!==productSettlementDebits)
      throw Error('Product claim settlement evidence does not match company ledger totals');
    let ordinarySettlementCredits=roundMoney((ledger?.settlementCredits??0)-productSettlementCredits);
    let ordinarySettlementDebits=roundMoney((ledger?.settlementDebits??0)-productSettlementDebits);
    if(ordinarySettlementCredits<0||ordinarySettlementDebits<0)throw Error('Product rollover exceeds total employee settlements');
    const unified=unifiedPartnerProof?.get(employeeId);
    if(unified){
      const pi=(n:number)=>Math.round(roundMoney(n)*100);
      const projected=projectUnifiedPartnerBucketsDraft({
        month:String(year)+'-'+String(month).padStart(2,'0'),salaryMinor:pi(ledgerSalary),combinedTargetMinor:pi(ledgerTarget),
        advanceMinor:pi(ledger?.advanceDebits??0),payoutMinor:pi(ledger?.payoutDebits??0),
        allocatedRetailAdvanceMinor:allocation?.allocatedAdvanceMinor??0,allocatedRetailPayoutMinor:allocation?.allocatedPayoutMinor??0,
        settlementCreditsMinor:pi(ledger?.settlementCredits??0),settlementDebitsMinor:pi(ledger?.settlementDebits??0),
        legacyRetailSettlementCreditsMinor:pi(productSettlementCredits),legacyRetailSettlementDebitsMinor:pi(productSettlementDebits),
      },unified);
      if(projected){
        ledgerTarget=projected.ordinaryTargetMinor/100;
        liveSalaryAndTarget=projected.ordinaryAccruedMinor/100;
        ordinary={advanceDebits:projected.advanceMinor/100,payoutDebits:projected.payoutMinor/100};
        ordinarySettlementCredits=projected.settlementCreditsMinor/100;ordinarySettlementDebits=projected.settlementDebitsMinor/100;
      }
    }
    const { moneyTaken } = computeEmployeeWithdrawalBuckets({
      ...ordinary,
      salaryAndTarget: liveSalaryAndTarget,
      revenue: fundingCredits,
    });
    const liveAdvanceExcess = computePartnersAdvanceExcess({
      ...ordinary,
      salaryAndTarget: liveSalaryAndTarget,
      fundingCredits,
      // Settlement includes incoming prior-month carryover, inter-branch credit,
      // and their reversals. Net coverage is not a new salary or shop expense.
      settlementCredits: ordinarySettlementCredits,
      settlementDebits: ordinarySettlementDebits,
    });

    const override = useLiveNumbers
      ? undefined
      : getEmployeePartnerOverrideFromMap(
          partnerOverrides,
          employeeId,
          year,
          month
        );
    const overridden = applyEmployeePartnerOverride({
      override,
      actualRevenue: baseShopRevenue,
      paidSalaryOrAdvance: calculatedPaid,
      salaryAndTarget: liveSalaryAndTarget,
      advanceExcess: liveAdvanceExcess,
      isServiceWorker,
      // Actual role is retained separately; only the applicable default is passed here.
      isBarber: standingBarberDiscount && isBarber,
    });

    const employeeName =
      actual?.employeeName ??
      advance?.employeeName ??
      ledger?.empName ??
      employeeNames.get(employeeId) ??
      'غير محدد';

    return {
      summary: {
        employeeId,
        employeeName,
        isServiceWorker,
        shopRevenue: overridden.shopRevenue,
        paidSalaryAndAdvances: overridden.paidSalaryAndAdvances,
        hasSpecialAccounting: overridden.hasSpecialAccounting,
        ledgerSalary,
        ledgerTarget,
        salaryAndTarget: overridden.salaryAndTarget,
        moneyTaken,
        advanceExcess: overridden.advanceExcess,
      },
      control: {
        employeeId,
        employeeName,
        isServiceWorker,
        isBarber,
        live: {
          shopRevenue: baseShopRevenue,
          salaryAndTarget: liveSalaryAndTarget,
          advanceExcess: liveAdvanceExcess,
          ledgerSalary,
          ledgerTarget,
        },
        override: displayEmployeeOverride(override, standingBarberDiscount && isBarber),
      } satisfies PartnersEmployeeControlRow,
    };
  });

  rows.sort((a, b) => {
    const revenueDiff = (b.summary.shopRevenue ?? -1) - (a.summary.shopRevenue ?? -1);
    if (revenueDiff !== 0) return revenueDiff;
    return a.summary.employeeName.localeCompare(b.summary.employeeName, 'ar');
  });

  return {
    employeeSummary: rows.map((row) => row.summary),
    controlRows: rows.map((row) => row.control),
  };
}
