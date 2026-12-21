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
