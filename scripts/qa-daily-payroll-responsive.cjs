/** Real panel, loopback-only synthetic endpoints. Never mutate a database. */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const origin = 'http://127.0.0.1:5500';
if (process.env.CI !== 'true' || ['DB_SERVER', 'CLOUD_DB_SERVER', 'LOCAL_DB_SERVER', 'DB_PASSWORD'].some(k => process.env[k])) {
  throw Error('Daily payroll browser QA requires an isolated CI runner');
}
const gleem = { branchId: 1, branchCode: 'GLEEM', branchName: 'جليم' };
const camp = { branchId: 3, branchCode: 'CAMP_CAESAR', branchName: 'كامب شيزار' };
const items = Array.from({ length: 28 }, (_, i) => ({
  ...gleem, workDate: `2026-12-${String(i + 1).padStart(2, '0')}`,
  persistedState: 'OPEN', recommendedState: 'NEEDS_REVIEW', blockerCount: 1,
  readyToClose: false, readyEmployeeCount: 0, employeeCount: 11,
  shortBlockerSummary: 'جلسة حضور مفتوحة×1 · بدون حضور أو إجازة/غائب×1',
}));
const day = { ...gleem, workDate: '2026-12-27', persistedState: 'OPEN', recommendedState: 'NEEDS_REVIEW',
  blockerCount: 1, readyToClose: false, readyEmployeeCount: 0, employeeCount: 11,
  shortBlockerSummary: 'جلسة حضور مفتوحة×1', totalWage: 2145.92, totalHours: 71.6, payrollRowCount: 8 };
const cards = [day, { ...camp, workDate: day.workDate, persistedState: 'CLOSED', recommendedState: 'CLOSED',
  blockerCount: 0, readyToClose: false, readyEmployeeCount: 3, employeeCount: 3,
  shortBlockerSummary: 'جاهز للإقفال', totalWage: 434.56, totalHours: 19.3, payrollRowCount: 2 }];
const summary = { employeeCount: 11, readyEmployeeCount: 0, blockerCount: 1, warningCount: 0,
  payrollRowCount: 8, targetRowCount: 0, totalHours: 71.6, totalWage: 2145.92, totalTargetAmount: 0, hasActivity: true };
const payrollSummary = { total: 0, totalWage: 0, totalHours: 0, postedCount: 0, generatedCount: 0,
  earnedCount: 0, repairCount: 0, totalExpenseAmount: 0, totalEmployeeIncomeAmount: 0 };
async function fixtureApi(route, onWrite) {
  const req = route.request(), url = new URL(req.url());
  if (url.origin !== origin) return route.abort();
  if (!url.pathname.startsWith('/api/')) return route.continue();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) { onWrite(); return route.abort(); }
  const path = url.pathname, date = url.searchParams.get('workDate') || day.workDate;
  let out = {};
  if (path === '/api/branches/active') out = { activeBranch: { BranchID: 1, BranchCode: 'GLEEM', BranchName: 'جليم' } };
  else if (path === '/api/branches/available') out = { branches: [gleem, camp].map(b => ({
    BranchID: b.branchId, BranchCode: b.branchCode, BranchName: b.branchName, CanOperate: true, CanSwitch: true, CanViewReports: true,
  })) };
  else if (path.endsWith('/open-days')) out = { items };
  else if (path.endsWith('/readiness-by-date')) out = { branches: cards.map(c => ({ ...c, workDate: date })) };
  else if (path.endsWith('/readiness')) out = { ...day, workDate: date, isVirtualOpen: true, blockers: [], warnings: [], employees: [], summary, closeAudit: null, elapsedMs: 3 };
  else if (path === '/api/payroll/daily') out = { rows: [], summary: payrollSummary, missingMappingEmps: [] };
  else if (path.endsWith('/targets')) out = { employees: [], totals: null, planConflicts: [], sameDayMultiBranchEmployees: [] };
  else if (path.endsWith('/auto-generate')) out = { found: false };
  return route.fulfill({ json: out });
}
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [320, 375, 390, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'ar-EG', serviceWorkers: 'block' });
      try {
        const page = await context.newPage(); let writes = 0;
        await page.route('**/*', route => fixtureApi(route, () => { writes++; }));
        await page.goto(origin + '/start?managerClosing=1&date=2026-12-27', { waitUntil: 'load' });
        const monitor = page.getByRole('region', { name: 'أيام تحتاج إقفال' });
        // Next streaming may retain a hidden pre-hydration copy. Verify the single visible hub.
        const hub = page.locator('[data-testid="daily-payroll-date-hub"]:visible');
        await monitor.getByRole('button', { name: 'عرض باقي الأيام (24)' }).waitFor();
        assert.equal(await hub.count(), 1, 'one visible date hub');
        assert.equal(await monitor.getByRole('button', { name: 'فتح اليوم', exact: true }).count(), 4);
        for (const panel of [hub, monitor]) {
          assert.ok(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1), 'panel must not overflow horizontally');
        }
        await monitor.getByRole('button', { name: 'عرض باقي الأيام (24)' }).click();
        assert.equal(await monitor.getByRole('button', { name: 'فتح اليوم', exact: true }).count(), 28);
        await monitor.getByRole('button', { name: 'عرض أقل' }).click();
        assert.equal(await monitor.getByRole('button', { name: 'فتح اليوم', exact: true }).count(), 4);
        assert.equal(writes, 0);
        console.log('DAILY_PAYROLL_VIEWPORT_PASS width=' + width + ' 4/28 expandable, compact, no writes');
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
