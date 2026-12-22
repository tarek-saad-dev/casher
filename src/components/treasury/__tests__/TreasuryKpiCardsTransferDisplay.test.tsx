// @vitest-environment happy-dom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import TreasuryKpiCards from '../TreasuryKpiCards';

it('shows the proven transfer amount once outside both visible totals', () => {
  const summary = { totalInflow: 28, totalOutflow: 3, grandNet: 25, cashNet: 19, transactionCount: 4, topPaymentMethod: 'Cash' };
  const raw = renderToStaticMarkup(<TreasuryKpiCards summary={summary} />);
  const html = renderToStaticMarkup(<TreasuryKpiCards summary={summary} internalTransferAmount={42.15} />);
  expect(html).toContain('تحويلات بين طرق الدفع (خارج الوارد والصادر)');
  expect(html).toContain('مبلغ التحويلات معروض مرة واحدة');
  expect(html.match(/٤٢٫١٥/g)).toHaveLength(1);
  expect(raw).not.toContain('تحويلات بين طرق الدفع');
  expect(html).toContain('٢٨٫٠٠');
  expect(html).toContain('٣٫٠٠');
});
