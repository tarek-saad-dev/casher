import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const files = [
  "src/app/admin/audit/cash-move-classification/page.tsx",
  "src/app/admin/audit/unspecified-payment-methods/page.tsx",
  "src/app/admin/customers/follow-up/page.tsx",
  "src/app/admin/monthly-closing/page.tsx",
  "src/components/admin/EmployeeManagementModal.tsx",
  "src/app/admin/booking/operations/BookingOperationsDashboard.tsx",
  "src/app/admin/day/page.tsx",
  "src/app/admin/partners/page.tsx",
  "src/app/admin/permissions/users/page.tsx",
  "src/app/admin/payment-methods/page.tsx",
  "src/app/admin/settings/printing/page.tsx",
  "src/app/admin/tenant/page.tsx",
  "src/app/admin/branches/[id]/activate/page.tsx",
  "src/app/admin/branches/[id]/readiness/page.tsx",
  "src/app/admin/branches/[id]/setup/employees/page.tsx",
  "src/app/admin/branches/[id]/setup/opening-cash/page.tsx",
  "src/app/admin/branches/[id]/setup/opening-inventory/page.tsx",
  "src/app/admin/branches/[id]/setup/page.tsx",
  "src/app/admin/branches/[id]/setup/partners/page.tsx",
  "src/app/admin/branches/[id]/setup/payroll-targets/page.tsx",
  "src/components/tenant/AppManagerClient.tsx",
  "src/components/tenant/TenantBillingClient.tsx",
  "src/components/tenant/ModularDraftClient.tsx",
  "src/components/tenant/WorkspaceReadinessPanel.tsx"
];

describe('administration semantic palette', () => {
  it('keeps migrated administrative screens free of legacy fixed hues', () => {
    for (const path of files) {
      const screen = readFileSync(join(process.cwd(), path), 'utf8').replace(/(?<![\w-])print:[\w/-]+/g, '');
      expect(screen, path).not.toMatch(/(?:bg|text|border|ring|from|via|to|fill|stroke|placeholder|outline)-(?:slate|gray|zinc|neutral|stone|blue|cyan|teal|pink|rose|red|orange|amber|violet|purple|indigo|emerald|green|white|sky|yellow)(?:-\d+|\/\d+|\b)|#[0-9a-f]{6}\b|rgba?\(/i);
    }
  });
  it('uses paired semantic foregrounds on closing and audit actions', () => {
    const audit = readFileSync(join(process.cwd(), files[0]), 'utf8');
    const closing = readFileSync(join(process.cwd(), files[3]), 'utf8');
    expect(audit).toContain('bg-primary text-primary-foreground');
    expect(closing).toContain('bg-destructive text-destructive-foreground');
    expect(closing).toContain('bg-success');
  });
});
