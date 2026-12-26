/** Real employee ledger component in a runner-only public fixture; all API calls are synthetic. */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const origin = 'http://127.0.0.1:5500';
if (process.env.CI !== 'true' || ['DB_SERVER','CLOUD_DB_SERVER','LOCAL_DB_SERVER','DB_PASSWORD'].some(k => process.env[k])) {
  throw Error('Employee ledger browser QA requires an isolated CI runner');
}
const branches = [
  { branchId: 1, branchCode: 'GLEEM', branchName: 'جليم', label: 'جليم' },
  { branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'كامب شيزار', label: 'كامب شيزار' },
];
const base = {
  salary: 1234.56, target: 120, funding: 20, payout: 45, revenueWithdrawal: 0, advance: 15,
  deductions: 5, settlementNet: 0, balance: 1309.56, salaryCredits: 1234.56, targetCredits: 120,
  fundingCredits: 20, repaymentCredits: 0, settlementCredits: 0, advanceDebits: 15, payoutDebits: 45,
  deductionDebits: 5, settlementDebits: 0, exactTargetCredits: 120, actualDeductionDebits: 5,
};
const second = { ...base, salary: 0, target: 0, funding: 0, payout: 0, advance: 25, deductions: 0,
  balance: -25, salaryCredits: 0, targetCredits: 0, fundingCredits: 0, advanceDebits: 25, payoutDebits: 0,
  deductionDebits: 0, exactTargetCredits: 0, actualDeductionDebits: 0 };
const employee = { empId: 12, empName: 'موظف تجريبي', ...base, overallBalance: 1284.56,
  branches: { GLEEM: { ...base, ...branches[0] }, CAMP_CAESAR: { ...second, ...branches[1] } },
  revenue: 0, payoutWithinDues: 0, advanceExcess: 0 };
function summary(month) { return { month, ledgerDualWriteEnabled: true, operatingBranch: branches[0],
  accessibleBranches: branches, tableBranches: branches, employees: [employee], totals: employee,
  productTarget: { available: true, authorizedBranchIds: [1], netMinorByEmployeeBranch: { '12:1': 1234 }, operationBranchIds: [1] } }; }
function ledger(month) { return { entries: [{
  id: 21, empId: 12, empName: 'موظف تجريبي', branchId: 1, branchCode: 'GLEEM', branchName: 'جليم',
  entryDate: month + '-01', entryDirection: 'credit', entryReason: 'salary', amount: 1234.56,
  payrollMonth: month, refType: 'Fixture', refId: 21, notes: 'مرجع ١٢ / ۳۴، ' + 'ملاحظة طويلة للتأكد من ظهور النص بالكامل على الهاتف. '.repeat(3),
  isVoided: false, cashMoveId: null, attendanceId: null, createdByUserId: 1, createdAt: 'fixture',
}], totalCredits: 1234.56, totalDebits: 0, balance: 1234.56 }; }
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [320, 375, 390, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'ar-EG', serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        let writes = 0;
        await page.route('**/*', async route => {
          const req = route.request(), url = new URL(req.url());
          if (url.origin !== origin) return route.abort();
          if (!url.pathname.startsWith('/api/')) return route.continue();
          if (!['GET','HEAD','OPTIONS'].includes(req.method())) { writes++; return route.abort(); }
          const json = (data, status = 200) => route.fulfill({ status, json: data });
          const month = url.searchParams.get('month') || '2026-12';
          if (url.pathname === '/api/admin/hr/employee-ledger/summary') return json(summary(month));
          if (url.pathname === '/api/admin/hr/employee-ledger') return json(ledger(month));
          if (url.pathname === '/api/employees') return json([{ EmpID: 12, EmpName: employee.empName }]);
          if (url.pathname === '/api/incomes/meta') return json({ paymentMethods: [{ PaymentID: 2, PaymentMethod: 'كاش' }] });
          return json({}, 401);
        });
        await page.goto(origin + '/start', { waitUntil: 'load' });
        // Next streaming can retain a hidden server-rendered copy until hydration.
        // Test the single visible ledger and fail if two are actually displayed.
        const panel = page.locator('[data-testid="employee-ledger-panel"]:visible');
        await panel.getByText('1,234.56', { exact: true }).first().waitFor();
        assert.equal(await panel.count(), 1, 'one visible ledger panel');
        assert.ok(!(await panel.innerText()).match(/[\u0660-\u0669\u06f0-\u06f9]/), 'Arabic/Persian digit escaped presentation normalization');
        const summaryTable = panel.getByTestId('ledger-summary-table');
        const entryTable = panel.getByTestId('ledger-entries-table');
        assert.equal(await summaryTable.locator('tbody tr').count(), 2);
        assert.equal(await entryTable.locator('tbody tr').count(), 1);
        for (const table of [summaryTable, entryTable]) {
          const metrics = await table.evaluate(t => ({
            display: getComputedStyle(t.querySelector('tbody tr')).display,
            width: t.clientWidth, scroll: t.scrollWidth,
            wrapperWidth: t.parentElement.clientWidth, wrapperScroll: t.parentElement.scrollWidth,
            cellLabel: getComputedStyle(t.querySelector('tbody td[data-label]'), '::before').content,
          }));
          if (width < 1024) {
            assert.equal(metrics.display, 'grid', 'mobile rows are cards');
            assert.ok(metrics.scroll <= metrics.width + 1, 'mobile ledger table must not scroll horizontally');
            assert.ok(metrics.wrapperScroll <= metrics.wrapperWidth + 1, 'mobile ledger container must not scroll horizontally');
            assert.ok(metrics.cellLabel !== 'none' && metrics.cellLabel !== 'normal', 'card includes a visible data label');
          } else {
            assert.equal(metrics.display, 'table-row', 'desktop remains the table presentation');
          }
        }
        assert.ok(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'whole ledger panel must not overflow horizontally');
        await panel.getByRole('button', { name: 'جليم', exact: true }).click();
        const payout = summaryTable.getByRole('button', { name: 'تسوية رصيد الشهر' }).first();
        await payout.click();
        const dialog = page.getByRole('dialog');
        await dialog.getByText(/1,309\.56/).waitFor();
        assert.ok(!(await dialog.innerText()).match(/[\u0660-\u0669\u06f0-\u06f9]/));
        const box = await dialog.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, 'dialog fits viewport');
        await dialog.getByRole('button', { name: 'إلغاء' }).click();
        assert.equal(writes, 0);
        console.log('EMPLOYEE_LEDGER_VIEWPORT_PASS width=' + width + ' mobileCards=' + (width < 1024) + ' Western digits, branch action, no writes');
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
