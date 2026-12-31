/** Real adjustment-page content in a loopback-only fixture; all API writes are synthetic. */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const origin = 'http://127.0.0.1:5507';
if (process.env.CI !== 'true' || ['DB_SERVER', 'CLOUD_DB_SERVER', 'LOCAL_DB_SERVER', 'DB_PASSWORD', 'CLOUD_DB_PASSWORD', 'LOCAL_DB_PASSWORD'].some(k => process.env[k])) {
  throw Error('Partner overrides browser QA requires an isolated runner');
}
const live = { shopRevenue: 10000, salaryAndTarget: 1500, advanceExcess: 20, ledgerSalary: 1200, ledgerTarget: 300 };
const initial = [
  { employeeId: 11, employeeName: 'موظف تجريبي ذو اسم طويل للاختبار', isServiceWorker: true, live,
    override: { actualRevenue: { mode: 'subtract_pct', value: 10 }, salaryAndTarget: { mode: 'keep_pct', value: 75 }, advanceExcess: { mode: 'static', value: 0 }, note: 'ملاحظة قديمة' } },
  { employeeId: 12, employeeName: 'موظف آخر', isServiceWorker: true, live, override: null },
];
const makeSheet = (rows, revision, month = 12) => ({
  year: 2026, month, monthKey: '2026-' + String(month).padStart(2, '0'), branchId: 3,
  branchCode: 'CAMP_CAESAR', branchName: 'كامب شيزار', employees: rows, revision,
  catalog: [...initial.map(({ employeeId, employeeName }) => ({ employeeId, employeeName })), { employeeId: 22, employeeName: 'موظف إضافي' }],
  presetEmployees: [{ employeeId: 22, label: 'موظف إضافي' }],
});
async function checkGeometry(page, width) {
  const main = page.locator('main[data-fixture="partners-overrides"]');
  const result = await main.evaluate(e => ({
    body: document.documentElement.scrollWidth, document: document.documentElement.clientWidth,
    root: e.scrollWidth, client: e.clientWidth,
    offscreen: Array.from(e.querySelectorAll('button,a,input,[role=combobox]')).filter(el => {
      const r = el.getBoundingClientRect();
      return !!r.width && (r.left < -1 || r.right > document.documentElement.clientWidth + 1);
    }).map(el => el.textContent || el.getAttribute('placeholder') || el.title),
  }));
  assert.ok(result.body <= result.document + 1 && result.root <= result.client + 1, 'page scrolls horizontally at ' + width + ': ' + JSON.stringify(result));
  assert.deepEqual(result.offscreen, [], 'controls must fit viewport at ' + width);
}
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
  try {
    for (const width of [320, 375, 390, 768, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'ar-EG', serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(60_000);
        let rows = structuredClone(initial), revision = 'initial', writes = [], unexpectedWrites = [];
        await page.route('**/*', async route => {
          const req = route.request(), url = new URL(req.url());
          if (url.origin !== origin) return route.abort();
          if (!url.pathname.startsWith('/api/')) return route.continue();
          if (url.pathname === '/api/admin/reports/partners-overrides') {
            if (req.method() === 'GET') return route.fulfill({ json: makeSheet(rows, revision, Number(url.searchParams.get('month'))) });
            if (req.method() === 'PUT') {
              const body = req.postDataJSON(); writes.push(body);
              assert.equal(body.revision, revision);
              rows = body.entries.map(({ employeeId, ...override }) => {
                const row = initial.find(e => e.employeeId === employeeId);
                if (!row) throw Error('Unexpected fixture employee');
                return { ...row, override: Object.keys(override).length ? override : null };
              });
              revision = 'revision-' + writes.length;
              return route.fulfill({ json: { ...makeSheet(rows, revision), success: true } });
            }
          }
          if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) { unexpectedWrites.push(url.pathname); return route.abort(); }
          return route.fulfill({ json: {} });
        });
        await page.goto(origin + '/start?year=2026&month=12', { waitUntil: 'domcontentloaded', timeout: 120_000 });
        await page.getByText(initial[0].employeeName, { exact: true }).waitFor();
        await checkGeometry(page, width);
        // Same inputs for table and cards: do not allow duplicated form controls.
        assert.equal(await page.getByRole('combobox').count(), 9);
        assert.equal(await page.getByText('من النظام:', { exact: false }).count(), 6);
        assert.equal(await page.getByRole('link', { name: 'عرض تقرير الشركاء' }).count(), 1);
        assert.equal(await page.getByRole('link', { name: 'عرض تقرير الشهر الحقيقي' }).count(), 1);
        const first = page.getByRole('row').filter({ hasText: initial[0].employeeName });
        await first.getByRole('button', { name: 'إعادة لأرقام النظام' }).click();
        await page.getByRole('button', { name: 'حفظ وتطبيق على التقرير' }).click();
        await page.getByText('تم حفظ التعديلات', { exact: false }).waitFor();
        assert.deepEqual(writes[0], { year: 2026, month: 12, branchId: 3, revision: 'initial', entries: [{ employeeId: 11 }, { employeeId: 12 }] });
        assert.equal(await page.getByText('كل الأرقام من النظام', { exact: true }).count(), 1);
        await first.getByRole('combobox', { name: 'دخل للمحل' }).click();
        await page.getByRole('option', { name: 'رقم ثابت' }).click();
        await first.getByRole('spinbutton', { name: 'قيمة دخل للمحل' }).fill('7350.25');
        await first.getByRole('textbox', { name: 'ملاحظة داخلية' }).fill('حفظ تجريبي');
        await page.getByRole('button', { name: 'حفظ وتطبيق على التقرير' }).click();
        await page.getByText('تم حفظ التعديلات', { exact: false }).waitFor();
        assert.deepEqual(writes[1], { year: 2026, month: 12, branchId: 3, revision: 'revision-1',
          entries: [{ employeeId: 11, actualRevenue: { mode: 'static', value: 7350.25 }, note: 'حفظ تجريبي' }, { employeeId: 12 }] });
        await checkGeometry(page, width);
        const pageText = await page.locator('main[data-fixture="partners-overrides"]').innerText();
        assert.ok(!/[٠-٩۰-۹]/.test(pageText), 'visible amounts/dates must be Latin digits');
        assert.equal(unexpectedWrites.length, 0);
        console.log('PARTNER_OVERRIDES_VIEWPORT_PASS width=' + width + ' no overflow, single controls, exact reset/save payloads');
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
