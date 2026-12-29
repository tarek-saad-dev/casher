import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickAppointmentsBranches } from '@/lib/appointments/appointmentsBranchScope';

const branches = [
  { branchId: 1, branchName: 'Cut Gleem', shortName: 'جليم', lifecycleStatus: 'PUBLIC_LIVE' },
  { branchId: 3, branchName: 'Cut Camp Caesar', shortName: 'كامب سيزر', lifecycleStatus: 'PUBLIC_LIVE' },
  { branchId: 7, branchName: 'Other tenant', shortName: null, lifecycleStatus: 'PUBLIC_LIVE' },
  { branchId: 9, branchName: 'New branch', shortName: null, lifecycleStatus: 'SETUP' },
];
const tenant = new Set([1, 3, 9]);

describe('appointments screen: which branches it covers', () => {
  it('the active branch first, then every other branch of the tenant the user may operate', () => {
    const r = pickAppointmentsBranches({
      activeBranchId: 1,
      activeBranchName: 'جليم',
      isSuperAdmin: false,
      access: [{ branchId: 1, canOperate: true }, { branchId: 3, canOperate: true }, { branchId: 7, canOperate: true }],
      branches,
      tenantBranchIds: tenant,
    });
    expect(r).toEqual([
      { branchId: 1, branchName: 'جليم', active: true },
      { branchId: 3, branchName: 'كامب سيزر', active: false },
    ]);
  });

  it('leaves out a branch the user may only view, and a branch still in setup', () => {
    const r = pickAppointmentsBranches({
      activeBranchId: 3,
      activeBranchName: 'كامب سيزر',
      isSuperAdmin: false,
      access: [{ branchId: 3, canOperate: true }, { branchId: 1, canOperate: false }, { branchId: 9, canOperate: true }],
      branches,
      tenantBranchIds: tenant,
    });
    expect(r.map((b) => b.branchId)).toEqual([3]);
  });

  it('a super admin sees every live branch of the tenant, never another tenant', () => {
    const r = pickAppointmentsBranches({
      activeBranchId: 3,
      activeBranchName: 'كامب سيزر',
      isSuperAdmin: true,
      access: [],
      branches,
      tenantBranchIds: tenant,
    });
    expect(r.map((b) => b.branchId)).toEqual([3, 1]);
  });

  it('the routes check the requested branch before reading or writing it', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/operations/appointments/route.ts'), 'utf8');
    expect(route).toContain('resolveAppointmentsBranch(branch, auth.isSuperAdmin === true, body.branchId)');
    expect(route).toContain('listAppointmentsBranches(branch, auth.isSuperAdmin === true)');
    expect(route).not.toContain('branchId: Number(body.branchId)');
    const affected = readFileSync(join(process.cwd(), 'src/app/api/operations/affected-bookings/route.ts'), 'utf8');
    expect(affected).toContain('resolveAppointmentsBranch(branch, auth.isSuperAdmin === true, requestedBranch)');
  });
});
