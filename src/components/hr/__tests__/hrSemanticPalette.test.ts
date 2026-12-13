import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEME_TOKENS } from '@/lib/theme';

const files = [
  "src/components/hr/AttendanceBreaksDialog.tsx",
  "src/components/hr/AttendanceReminder.tsx",
  "src/components/hr/DailyPayrollSmartFixModal.tsx",
  "src/components/hr/DailyTargetDetailsDialog.tsx",
  "src/components/hr/EmployeeAdditionalTargetModal.tsx",
  "src/components/hr/EmployeeAdvanceRepaymentModal.tsx",
  "src/components/hr/EmployeeBranchPayrollFields.tsx",
  "src/components/hr/EmployeeFundingModal.tsx",
  "src/components/hr/EmployeeInterBranchSettlementModal.tsx",
  "src/components/hr/EmployeePayoutModal.tsx",
  "src/components/hr/EmployeeTargetSettingsModal.tsx",
  "src/components/hr/MonthlySalaryPostModal.tsx",
  "src/components/hr/MoveEmployeeDayBranchModal.tsx",
  "src/components/hr/SmartAttendanceFixDialog.tsx",
  "src/components/hr/EmployeeMonthlyReportPanel.tsx",
  "src/components/hr/EmployeeMonthlySheetPanel.tsx",
  "src/components/hr/EmployeeHrFormModal.tsx",
  "src/components/hr/BranchTransferPage.tsx",
  "src/components/hr/RetroPayrollAgreementReview.tsx"
];
describe('HR semantic palette', () => {
  it('keeps legacy hue classes and fixed hex colors out of migrated HR dialogs', () => {
    for (const path of files) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      expect(source, path).not.toMatch(/(?:bg|text|border|ring|from|to|fill|stroke|placeholder)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|#[0-9a-f]{6}\b|rgba?\(/i);
      for (const [, token] of source.matchAll(/var\((--[a-z-]+)\)/g)) {
        expect(THEME_TOKENS.light, path).toHaveProperty(token);
        expect(THEME_TOKENS.dark, path).toHaveProperty(token);
      }
    }
  });
});
