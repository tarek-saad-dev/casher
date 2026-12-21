/**
 * The staff identity a service call runs as, and the short-lived session that carries it.
 *
 * The bridge has no permission model of its own. It resolves a real user row and a real branch row,
 * then mints an ordinary `pos_session` cookie for that pair using the app's own signer. The route
 * that follows runs every check it runs for a browser: active branch, branch operation access, page
 * permission, tenant binding, subscription. If the identity cannot do something, the route refuses
 * it exactly as it would refuse a person.
 *
 * The cookie never leaves the process: it is handed to one loopback request and discarded.
 */
import 'server-only';
import { getBranchById, getUserActiveStatus } from '@/lib/branch/repository';
import { resolveStaffTenantContextForRequest } from '@/platform/tenant/tenantContext';
import { SESSION_COOKIE_NAME, encodeSessionPayload } from '@/lib/session';
import { BRANCH_SESSION_VERSION, type SessionPayload } from '@/lib/session-types';

export type ServiceIdentity = {
  readonly userId: number;
  readonly userName: string;
  readonly userLevel: 'admin' | 'user';
};

export type ServiceIdentityResult =
  | {
      readonly ok: true;
      readonly identity: ServiceIdentity;
      readonly branchId: number;
      readonly branchCode: string;
      readonly tenantId: string;
      readonly membershipId: string;
    }
  | {
      readonly ok: false;
      readonly status: 403 | 503;
      readonly code: string;
      readonly message: string;
    };

export async function resolveServiceIdentity(input: {
  readonly runAsUserId: number;
  readonly branchId: number;
  readonly tenantId: string;
}): Promise<ServiceIdentityResult> {
  const { runAsUserId, branchId } = input;
  const user = await getUserActiveStatus(runAsUserId);
  if (!user.exists || user.isDeleted || !user.userName) {
    return {
      ok: false,
      status: 403,
      code: 'SERVICE_IDENTITY_UNAVAILABLE',
      message: 'The service identity is not an active user',
    };
  }
  const branch = await getBranchById(branchId);
  if (!branch) {
    return { ok: false, status: 403, code: 'BRANCH_NOT_ALLOWED', message: 'Branch not found' };
  }
  if (!branch.isActive) {
    return { ok: false, status: 403, code: 'BRANCH_INACTIVE', message: 'Branch is not active' };
  }
  const branchCode = String(branch.branchCode ?? '').trim();
  if (branchCode === '') {
    return { ok: false, status: 503, code: 'BRANCH_CODE_MISSING', message: 'Branch has no code' };
  }
  const userLevel = String(user.userLevel ?? '').trim().toLowerCase() === 'admin' ? 'admin' : 'user';

  // A session is only meaningful with an authoritative tenant membership: the routes re-verify it,
  // so the bridge refuses here rather than minting a cookie that would be rejected three calls later.
  let membership: { tenantId: string; membershipId: string };
  try {
    const tenant = await resolveStaffTenantContextForRequest({
      userId: runAsUserId,
      activeBranchId: branchId,
      preferredTenantId: input.tenantId,
    });
    membership = { tenantId: tenant.tenantId, membershipId: tenant.membershipId };
  } catch {
    return {
      ok: false,
      status: 403,
      code: 'SERVICE_IDENTITY_UNAVAILABLE',
      message: 'The service identity has no active membership for this tenant and branch',
    };
  }
  if (membership.tenantId.toLowerCase() !== input.tenantId.toLowerCase()) {
    return {
      ok: false,
      status: 403,
      code: 'SERVICE_IDENTITY_UNAVAILABLE',
      message: 'The service identity is not a member of the token tenant',
    };
  }

  return {
    ok: true,
    identity: { userId: runAsUserId, userName: String(user.userName), userLevel },
    branchId,
    branchCode,
    tenantId: membership.tenantId,
    membershipId: membership.membershipId,
  };
}

/** Build the `Cookie` header value for one loopback call. */
export function mintServiceSessionCookie(input: {
  readonly identity: ServiceIdentity;
  readonly tenantId: string;
  readonly membershipId: string;
  readonly branchId: number;
  readonly branchCode: string;
  readonly nowMs?: number;
}): string {
  const payload: SessionPayload = {
    UserID: input.identity.userId,
    UserName: input.identity.userName,
    UserLevel: input.identity.userLevel,
    ActiveBranchID: input.branchId,
    ActiveBranchCode: input.branchCode,
    BranchSessionVersion: BRANCH_SESSION_VERSION,
    TenantId: input.tenantId,
    MembershipId: input.membershipId,
    iat: Math.floor((input.nowMs ?? Date.now()) / 1000),
  };
  return `${SESSION_COOKIE_NAME}=${encodeSessionPayload(payload)}`;
}
