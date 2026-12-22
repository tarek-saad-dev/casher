// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import TreasuryDailyIncomeSources from '../TreasuryDailyIncomeSources';

it('shows the cash-in source amounts without calling them partner profit or adding book-only carryover', () => {
  const html = renderToStaticMarkup(<TreasuryDailyIncomeSources total={30} sources={[
    { key: 'products', label: 'مبيعات المنتجات', amount: 30 },
  ]} />);
  expect(html).toContain('تفصيل إجمالي الوارد');
  expect(html).toContain('مبيعات المنتجات');
  expect(html).toContain('٣٠٫٠٠');
  expect(html).toContain('ترحيل المرتبات الدفتري بلا حركة خزنة مش داخل في الإجمالي');
});

it('does not surface irreconcilable figures as zero or substitute categories', () => {
  const html = renderToStaticMarkup(<TreasuryDailyIncomeSources total={100} sources={null} />);
  expect(html).toContain('تعذر مطابقة تفاصيل الوارد');
  expect(html).not.toContain('١٠٠٫٠٠');
});

const periodSummary = {
  employeeInvoiceNet: 107598.62, priorInvoiceServiceCash: 3130,
  selectedPeriodServiceCash: 107598.62, laterInvoiceServiceCash: 0,
  undatedInvoiceServiceCash: 0, serviceCash: 110728.62,
  productCash: 3251.38, totalCash: 122307.38,
};
const liveSources = [
  { key: 'services' as const, label: 'خدمات الصنايعية', amount: 110728.62 },
  { key: 'products' as const, label: 'مبيعات المنتجات', amount: 3251.38 },
  { key: 'internal-payment-transfers' as const, label: 'تحويلات داخلية بين طرق الدفع', amount: 1940 },
  { key: 'other' as const, label: 'باقي الوارد', amount: 6387.38 },
];

it('shows current net in a green comparison above the separate receipt sources without altering total', () => {
  const html = renderToStaticMarkup(<TreasuryDailyIncomeSources
    total={122307.38} sources={liveSources} periodSummary={periodSummary} />);
  expect(html).toContain('صافي خدمات فواتير الفترة');
  expect(html).toContain('text-success');
  expect(html).toContain('تحصيل خدمات فواتير الفترة');
  expect(html).toContain('تحصيل فواتير خدمات من فترات سابقة');
  expect(html).toContain('٣٬١٣٠٫٠٠');
  expect(html).toContain('مبيعات المنتجات');
  expect(html).toContain('١٢٢٬٣٠٧٫٣٨');
  expect(html).toContain('تحويلات داخلية بين طرق الدفع');
  expect(html.match(/١٬٩٤٠٫٠٠/g)).toHaveLength(1);
});

it('does not replace cash figures with invoice net, or turn mismatched snapshots into matches', () => {
  const html = renderToStaticMarkup(<TreasuryDailyIncomeSources
    total={122307.38} sources={liveSources} periodSummary={{ ...periodSummary, employeeInvoiceNet: 120000 }} />);
  expect(html).toContain('١٢٠٬٠٠٠٫٠٠');
  expect(html).toContain('١٠٧٬٥٩٨٫٦٢');

  const stale = renderToStaticMarkup(<TreasuryDailyIncomeSources
    total={122307.38} sources={liveSources} periodSummary={{ ...periodSummary, totalCash: 120000 }} />);
  expect(stale).not.toContain('صافي خدمات فواتير الفترة');
  expect(stale).toContain('١١٠٬٧٢٨٫٦٢');
});

it('organizes proved gross cash exactly once and puts unproved معادلة in review', () => {
  const html = renderToStaticMarkup(<TreasuryDailyIncomeSources
    total={122307.38} sources={liveSources} periodSummary={periodSummary}
    professionalSources={[
      ...liveSources.slice(0, 3),
      { key: 'employee-tips', label: 'إكراميات مستحقة للموظفين', amount: 25.25 },
      { key: 'employee-funding', label: 'تمويل من موظف', amount: 44.25 },
      { key: 'legacy-offset', label: 'معادلة', amount: 6317.88 },
    ]}
  />);
  expect(html).toContain('المبيعات وإيراد المحل');
  expect(html).toContain('تحويلات وتسويات وحركات غير إيرادية');
  expect(html).toContain('مبالغ واردة تخص الموظفين');
  expect(html).toContain('حركات تحتاج مراجعة');
  expect(html.indexOf('معادلة')).toBeGreaterThan(html.indexOf('حركات تحتاج مراجعة'));
  expect(html.match(/معادلة/g)).toHaveLength(1);
  expect(html.match(/١٬٩٤٠٫٠٠/g)).toHaveLength(2);
  expect(html.match(/١٢٢٬٣٠٧٫٣٨/g)).toHaveLength(1);
  expect(html).toContain('تحصيل فواتير خدمات من فترات سابقة');
});

it('renders RTL subtotals above same-color child categories and keeps scoped audit out of ordinary output', () => {
  const breakdown = [
    { key: 'employee-funding', label: 'تمويل من موظف', amount: 1357 },
    { key: 'employee-tips', label: 'إكراميات', amount: 790 },
    { key: 'internal-payment-transfers', label: 'تحويل داخلي', amount: 2040 },
    { key: 'unknown', label: 'معادلة', amount: 645 },
  ];
  const scopedAudit = '/treasury/daily/receipt-audit?dateFrom=2026-12-01&dateTo=2026-12-21';
  const manager = renderToStaticMarkup(<TreasuryDailyIncomeSources total={4832} sources={breakdown}
    professionalSources={breakdown} receiptAuditHref={scopedAudit} />);
  const ordinary = renderToStaticMarkup(<TreasuryDailyIncomeSources total={4832} sources={breakdown} />);
  expect(manager).toContain('dir="rtl"');
  expect(manager).toMatch(/data-cash-in-section="cash"[^>]*text-primary/);
  expect(manager).toMatch(/data-cash-in-section="employee"[^>]*text-info/);
  expect(manager).toMatch(/data-cash-in-section="review"[^>]*text-foreground/);
  expect(manager.indexOf('٢٬١٤٧٫٠٠')).toBeLessThan(manager.indexOf('تمويل من موظف'));
  expect(manager).toContain('إجمالي الوارد المسجل للمطابقة');
  expect(manager).toContain('مبالغ تخص الموظفين، مش ربح للمحل.');
  expect(manager).toContain('حركات للمطابقة، مش إيراد للمحل.');
  expect(manager.match(/٤٬٨٣٢٫٠٠/g)).toHaveLength(1);
  expect(manager).toContain('dateFrom=2026-12-01&amp;dateTo=2026-12-21');
  expect(ordinary).not.toContain('receipt-audit');
  expect(ordinary).not.toContain('data-cash-in-section');
});

it('keeps raw period invoice reconciliation while showing only adjusted treasury incoming', () => {
  const html = renderToStaticMarkup(<TreasuryDailyIncomeSources total={120367.38}
    rawTotalForPeriod={122307.38} sources={liveSources.filter(row => row.key !== 'internal-payment-transfers')}
    periodSummary={periodSummary} />);
  expect(html).toContain('صافي خدمات فواتير الفترة');
  expect(html).toContain('١٢٠٬٣٦٧٫٣٨');
  expect(html).not.toContain('تحويلات داخلية بين طرق الدفع');
});
