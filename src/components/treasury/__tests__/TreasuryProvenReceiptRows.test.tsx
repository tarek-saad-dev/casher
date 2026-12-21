// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import TreasuryProvenReceiptRows, { type ReceiptDetailsOutcome } from '../TreasuryProvenReceiptRows';

const synthetic = {
  kind: 'proven',
  rows: [
    { reference: 'TEST-A', amount: 100, party: { role: 'payer', displayName: 'دافع تجريبي' }, route: { from: 'وسيلة اختبار أ', to: 'وسيلة اختبار ب' } },
    { reference: 'TEST-B', amount: 75.50, party: { role: 'beneficiary', displayName: 'مستفيد تجريبي' } },
  ],
} satisfies ReceiptDetailsOutcome;

it('renders safe-direction names and distinct roles with a verified route only where supplied', () => {
  const html = renderToStaticMarkup(<TreasuryProvenReceiptRows authorized outcome={synthetic} />);
  expect(html).toContain('dir="rtl"');
  expect(html).toContain('text-inherit');
  expect(html).toContain('الدافع');
  expect(html).toContain('المستفيد');
  expect(html).toContain('<bdi>دافع تجريبي</bdi>');
  expect(html).toContain('<bdi>مستفيد تجريبي</bdi>');
  expect(html).toContain('وسيلة اختبار أ');
  expect(html).toContain('وسيلة اختبار ب');
  expect(html.match(/إلى:/g)).toHaveLength(1);
  expect(html).toContain('من تفاصيل البند، مش مبالغ إضافية');
});

it('keeps identities and counterparties out of denied or unproved HTML, even with unexpected fields', () => {
  for (const kind of ['denied', 'unproved'] as const) {
    const html = renderToStaticMarkup(<TreasuryProvenReceiptRows authorized outcome={{ ...synthetic, kind }} />);
    expect(html).not.toMatch(/تجريبي|وسيلة اختبار|TEST-A|TEST-B/);
  }
  const unauthorized = renderToStaticMarkup(<TreasuryProvenReceiptRows authorized={false} outcome={synthetic} />);
  expect(unauthorized).not.toMatch(/تجريبي|وسيلة اختبار|TEST-A|TEST-B/);
});

it('fails closed on duplicate references or missing party proof and never shows partial names', () => {
  const first = synthetic.rows[0];
  for (const rows of [[first, first], [first, { ...first, reference: 'other', party: { role: 'payer' as const, displayName: ' ' } }]]) {
    const html = renderToStaticMarkup(<TreasuryProvenReceiptRows authorized outcome={{ kind: 'proven', rows }} />);
    expect(html).toContain('أطراف الحركة مش مؤكدة');
    expect(html).not.toContain('دافع تجريبي');
  }
});


it('labels a proved ledger beneficiary as financially under review, not a fully classified settlement', () => {
  const html = renderToStaticMarkup(<TreasuryProvenReceiptRows authorized outcome={{ kind: 'proven',
    rows: [{ ...synthetic.rows[1], financialClassification: 'under-review' }],
  }} />);
  expect(html).toContain('المستفيد المسجّل في قيد التسوية');
  expect(html).toContain('التصنيف المالي يحتاج مراجعة');
  expect(html).toContain('مستفيد تجريبي');
});
