import { describe, expect, it } from 'vitest';
import { inspectStaffSessionSource, auditStaffSessionBoundaries } from './auditStaffSessionBoundaries';

describe('staff session boundary audit', () => {
  it('recognizes aliased imports, namespace imports and relative module paths', () => {
    const result = inspectStaffSessionSource('src/lib/branch/test.ts', `
      import { getSession as read, type SessionUser } from '@/lib/session';
      import * as sessions from '../session';
      export { verifySessionCookie } from '../session';
      const raw = 'pos_session';
      const late = import('@/lib/session');
    `);
    expect(result).toEqual({ path: 'src/lib/branch/test.ts', imports: ['(re-export)', '*', 'getSession'].sort(), rawCookie: true, dynamicImport: true });
  });
  it('does not confuse employee portal, type imports or comments with staff session consumers', () => {
    expect(inspectStaffSessionSource('src/example.ts', `
      import { getSession } from '@/lib/employee-portal/session';
      import type { SessionUser } from '@/lib/session';
      // pos_session
      const x = 'employee_portal_session';
    `)).toBeNull();
  });
  it('inventories actual issuance, renewal, server guards and raw cookie access', () => {
    const findings = auditStaffSessionBoundaries();
    const byPath = new Map(findings.map(item => [item.path, item]));
    expect(byPath.get('src/app/api/auth/login/route.ts')?.imports).toContain('createSession');
    expect(byPath.get('src/app/api/public/signup/complete/route.ts')?.imports).toContain('createSession');
    expect(byPath.get('src/lib/branch/switchBranch.ts')?.imports).toEqual(expect.arrayContaining(['createSession', 'verifySessionCookie']));
    expect(byPath.get('src/lib/api-auth.ts')?.imports).toContain('getSession');
    expect(byPath.get('src/components/guards/GlobalAccessGuard.tsx')?.imports).toContain('getSession');
    expect(byPath.get('src/proxy.ts')?.rawCookie).toBe(true);
    console.log('STAFF_SESSION_BOUNDARY_AUDIT ' + JSON.stringify({ count: findings.length, findings }));
  });
});
