import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { queueSettingsValidationError } from '@/lib/booking/branchBookingSettingsWrite';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('one writer for QueueBookingSettings', () => {
  it('both settings routes go through the shared writer', () => {
    for (const route of [
      'src/app/api/admin/booking-settings/route.ts',
      'src/app/api/queue/settings/route.ts',
    ]) {
      const src = read(route);
      expect(src).toContain('updateBranchBookingSettings');
      expect(src).not.toMatch(/UPDATE \[dbo\]\.\[QueueBookingSettings\]/);
    }
  });

  it('the settings screen saves and loads through one endpoint', () => {
    const page = read('src/app/admin/queue-booking-settings/page.tsx');
    expect(page).not.toContain("fetch('/api/queue/settings'");
    expect(page.match(/\/api\/admin\/booking-settings/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it('validates the queue columns it now owns', () => {
    expect(queueSettingsValidationError({ queuePrefix: 'A' })).toBeNull();
    expect(queueSettingsValidationError({ queuePrefix: 'AB#' })).toBeNull();
    expect(queueSettingsValidationError({ queuePrefix: 'AB1' })).not.toBeNull();
    expect(queueSettingsValidationError({ queuePrefix: 'ABCD' })).not.toBeNull();
    expect(queueSettingsValidationError({ queueStartNumber: 0 })).toBeNull();
    expect(queueSettingsValidationError({ queueStartNumber: 101 })).not.toBeNull();
    expect(queueSettingsValidationError({ defaultServiceMinutes: 30 })).toBeNull();
    expect(queueSettingsValidationError({ defaultServiceMinutes: 4 })).not.toBeNull();
    expect(queueSettingsValidationError({ QueuePrefix: 'A', QueueStartNumber: 1 })).toBeNull();
  });
});
