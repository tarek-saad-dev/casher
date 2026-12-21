import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import IncomeEntryGuidance from '../IncomeEntryGuidance';

it('explains distinct typed entry paths without buttons or navigation', () => {
  const html = renderToStaticMarkup(<IncomeEntryGuidance pastDate={false} />);
  for (const wording of ['رد سلفة', 'تمويل من موظف', 'تبس', 'نقطة البيع', 'إيراد آخر للمحل', 'تحصيل غير ربحي']) {
    expect(html).toContain(wording);
  }
  expect(html).not.toContain('href=');
  expect(html).not.toContain('<button');
  expect(html).not.toContain('<input');
});
it('adds same-date and responsible-person guidance for a prior day', () => {
  const html = renderToStaticMarkup(<IncomeEntryGuidance pastDate />);
  expect(html).toContain('يوم سابق');
  expect(html).toContain('بالتاريخ الصحيح');
});
