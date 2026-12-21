import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('partner report store-income detail period', () => {
  it('forwards the selected report year and month from the shared controlled/real view', () => {
    const source = readFileSync(
      'src/components/reports/partners/PartnersReportPageView.tsx',
      'utf8',
    );
    expect(source).toMatch(/<PartnersEmployeeFlowSection\s+year=\{year\}\s+month=\{month\}/);
  });
});
