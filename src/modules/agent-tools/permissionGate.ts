/**
 * Permission gate.
 *
 * Every tool call re-runs the caller's own checks at call time, through the same helpers the
 * wrapped route uses. Nothing here reads a cached role, a token claim or a "the bot is trusted"
 * shortcut: a denial is a denial, and the route runs its own checks again when it executes.
 *
 * The gate's only extra work is to resolve the identity used in the audit line (who, tenant,
 * branch) and to turn a NextResponse denial into a typed refusal.
 */
import 'server-only';
import { NextResponse } from 'next/server';
import {
  authenticate,
  isAuthResult,
  requireAdmin,
  requirePageAccess,
  requireTenantSession,
} from '@/lib/api-auth';
import {
  requireActiveBranchContext,
  requireBranchAdminAccess,
  requireBranchOperationAccess,
} from '@/lib/branch/context';
import { requireAuthenticatedBranchContext } from '@/lib/branch/operationalGates';
import { getSession } from '@/lib/session';
import type { AgentToolCheck, AgentToolDefinition } from './types';

export type AgentToolCaller = {
  readonly userId: number | null;
  readonly userName: string | null;
  readonly tenantId: string | null;
  readonly branchId: number | null;
};

export type AgentToolGateResult =
  | { readonly ok: true; readonly caller: AgentToolCaller }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly message: string;
    };

type CheckOutcome =
  | { readonly ok: true; readonly caller: Partial<AgentToolCaller> }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string };

const DENIAL_MESSAGES: Readonly<Record<string, string>> = {
  SESSION_REQUIRED: 'غير مصرح — يرجى تسجيل الدخول',
  PAGE_FORBIDDEN: 'غير مصرح — لا تملك صلاحية الوصول لهذه الصفحة',
  ADMIN_REQUIRED: 'غير مصرح — هذه العملية تتطلب صلاحية مدير',
  SUPER_ADMIN_REQUIRED: 'غير مصرح — هذه العملية لمدير النظام الكامل فقط',
  ACTIVE_BRANCH_REQUIRED: 'غير مصرح — لا يوجد فرع نشط لهذه الجلسة',
  BRANCH_OPERATION_FORBIDDEN: 'غير مصرح — لا تملك صلاحية تشغيل هذا الفرع',
  BRANCH_ADMIN_REQUIRED: 'غير مصرح — هذه العملية تتطلب صلاحية إدارة الفروع',
};

function deny(code: string, status: number): CheckOutcome {
  return {
    ok: false,
    status,
    code,
    message: DENIAL_MESSAGES[code] ?? 'غير مصرح',
  };
}

function isResponse(value: unknown): value is NextResponse {
  return value instanceof NextResponse;
}

async function runCheck(check: AgentToolCheck): Promise<CheckOutcome> {
  switch (check.kind) {
    case 'tenant_session': {
      const session = await requireTenantSession();
      if (isResponse(session)) return deny('SESSION_REQUIRED', session.status);
      return {
        ok: true,
        caller: {
          userId: session.UserID,
          userName: session.UserName,
          tenantId: session.TenantId ?? null,
          branchId: session.ActiveBranchID ?? null,
        },
      };
    }
    case 'session': {
      const session = await getSession();
      if (!session) return deny('SESSION_REQUIRED', 401);
      return {
        ok: true,
        caller: {
          userId: session.UserID,
          userName: session.UserName,
          tenantId: session.TenantId ?? null,
          branchId: session.ActiveBranchID ?? null,
        },
      };
    }
    case 'authenticated': {
      const auth = await authenticate();
      if (!isAuthResult(auth)) return deny('SESSION_REQUIRED', auth.status);
      return {
        ok: true,
        caller: {
          userId: auth.userId,
          userName: auth.userName,
          tenantId: auth.tenantId,
          branchId: auth.activeBranchId ?? null,
        },
      };
    }
    case 'authenticated_branch': {
      const branch = await requireAuthenticatedBranchContext();
      if (isResponse(branch)) return deny('ACTIVE_BRANCH_REQUIRED', branch.status);
      return {
        ok: true,
        caller: {
          userId: branch.userId,
          branchId: branch.branchId,
        },
      };
    }
    case 'page': {
      const auth = await requirePageAccess(check.pagePath);
      if (!isAuthResult(auth)) return deny('PAGE_FORBIDDEN', auth.status);
      return {
        ok: true,
        caller: {
          userId: auth.userId,
          userName: auth.userName,
          tenantId: auth.tenantId,
          branchId: auth.activeBranchId ?? null,
        },
      };
    }
    case 'admin': {
      const auth = await requireAdmin();
      if (!isAuthResult(auth)) return deny('ADMIN_REQUIRED', auth.status);
      return {
        ok: true,
        caller: {
          userId: auth.userId,
          userName: auth.userName,
          tenantId: auth.tenantId,
          branchId: auth.activeBranchId ?? null,
        },
      };
    }
    case 'super_admin': {
      const auth = await authenticate();
      if (!isAuthResult(auth)) return deny('SESSION_REQUIRED', auth.status);
      if (!auth.isSuperAdmin) return deny('SUPER_ADMIN_REQUIRED', 403);
      return {
        ok: true,
        caller: {
          userId: auth.userId,
          userName: auth.userName,
          tenantId: auth.tenantId,
          branchId: auth.activeBranchId ?? null,
        },
      };
    }
    case 'active_branch': {
      const branch = await requireActiveBranchContext();
      if (isResponse(branch)) return deny('ACTIVE_BRANCH_REQUIRED', branch.status);
      return {
        ok: true,
        caller: {
          userId: branch.userId,
          branchId: branch.branchId,
        },
      };
    }
    case 'branch_operation': {
      const branch = await requireBranchOperationAccess();
      if (isResponse(branch)) return deny('BRANCH_OPERATION_FORBIDDEN', branch.status);
      return {
        ok: true,
        caller: {
          userId: branch.userId,
          branchId: branch.branchId,
        },
      };
    }
    case 'branch_admin': {
      const admin = await requireBranchAdminAccess();
      if (isResponse(admin)) return deny('BRANCH_ADMIN_REQUIRED', admin.status);
      return {
        ok: true,
        caller: {
          userId: admin.userId,
          tenantId: admin.tenantId,
        },
      };
    }
    default: {
      const exhaustive: never = check;
      void exhaustive;
      return deny('UNKNOWN_CHECK', 403);
    }
  }
}

function mergeCaller(
  current: AgentToolCaller,
  next: Partial<AgentToolCaller>,
): AgentToolCaller {
  return {
    userId: current.userId ?? next.userId ?? null,
    userName: current.userName ?? next.userName ?? null,
    tenantId: current.tenantId ?? next.tenantId ?? null,
    branchId: current.branchId ?? next.branchId ?? null,
  };
}

export async function checkAgentToolAccess(
  definition: AgentToolDefinition,
): Promise<AgentToolGateResult> {
  let caller: AgentToolCaller = { userId: null, userName: null, tenantId: null, branchId: null };
  for (const check of definition.checks) {
    const outcome = await runCheck(check);
    if (!outcome.ok) return outcome;
    caller = mergeCaller(caller, outcome.caller);
  }
  return { ok: true, caller };
}
