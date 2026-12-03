import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const files = [
  "src/app/employee-portal/page.tsx",
  "src/app/employee-portal/portal-login.tsx",
  "src/components/employee-portal/EmployeePortalNav.tsx",
  "src/components/employee-portal/EmployeePortalShell.tsx",
  "src/app/employee-portal/EmployeeDailyChart.tsx",
  "src/app/employee-portal/DailyEfficiency.tsx",
  "src/app/employee-portal/bookings/today-bookings-client.tsx",
  "src/app/employee-portal/bookings/booking-handoff-sheet.tsx",
  "src/app/employee-portal/account-settings/page.tsx",
  "src/app/employee-portal/account-settings/username-form.tsx",
  "src/app/employee-portal/change-password/page.tsx",
  "src/app/employee-portal/change-password/password-change-form.tsx",
  "src/components/employee-portal/EnablePushNotifications.tsx",
  "src/app/employee-portal/bookings/page.tsx",
  "src/components/payroll/AdvancesTab.tsx",
  "src/components/payroll/AttendanceTab.tsx",
  "src/components/payroll/PayrollSettingsTab.tsx",
  "src/components/payroll/PayrollSummaryTab.tsx",
  "src/app/admin/hr/employees/[empId]/branch-schedule/page.tsx"
];

describe('employee portal and payroll semantic palette', () => {
  it('keeps migrated surfaces free of legacy fixed hues and colors', () => {
    for (const path of files) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      expect(source, path).not.toMatch(/(?:bg|text|border|ring|from|via|to|fill|stroke|placeholder|outline)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });
  it('pairs employee portal actions and chart marks with semantic tokens', () => {
    const login = readFileSync(join(process.cwd(), 'src/app/employee-portal/portal-login.tsx'), 'utf8');
    const chart = readFileSync(join(process.cwd(), 'src/app/employee-portal/EmployeeDailyChart.tsx'), 'utf8');
    expect(login).toContain('text-primary-foreground');
    expect(chart).toContain('bg-success');
    expect(chart).toContain('bg-warning');
  });
});
