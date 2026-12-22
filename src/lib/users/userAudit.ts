/**
 * One row in the sensitive-action trail for a staff-user change, carrying the same before/after the
 * bridge returns.
 *
 * Neither side can hold the password: `UserView` does not select that column, and the audit
 * sanitiser masks a password key anyway.
 *
 * A failed audit write must not fail the change: the bridge keeps its own row for a bot call, and a
 * person saving the same user in the UI still gets their save.
 */
import 'server-only';
import { writeSensitiveAuditEvent } from '@/lib/sensitiveActionAudit';
import type { SessionUser } from '@/lib/session-types';
import { changedUserFields, type UserView } from '@/lib/users/userView';

export type UserAuditAction = 'create_user' | 'update_user' | 'delete_user' | 'restore_user';

const METHOD: Readonly<Record<UserAuditAction, 'POST' | 'PUT' | 'DELETE'>> = {
  create_user: 'POST',
  update_user: 'PUT',
  delete_user: 'DELETE',
  restore_user: 'POST',
};

export async function auditUserChange(input: {
  actionType: UserAuditAction;
  sessionUser: SessionUser;
  entityId: number;
  before: UserView | null;
  after: UserView | null;
  request: Request;
}): Promise<void> {
  try {
    await writeSensitiveAuditEvent({
      actionType: input.actionType,
      user: input.sessionUser,
      request: input.request,
      actionMethod: METHOD[input.actionType],
      endpointPath:
        input.actionType === 'create_user'
          ? '/api/users'
          : input.actionType === 'restore_user'
            ? `/api/users/${input.entityId}/restore`
            : `/api/users/${input.entityId}`,
      entityType: 'TblUser',
      entityId: input.entityId,
      executionStatus: 'success',
      oldData: input.before,
      newData: input.after,
      changedFields: changedUserFields(input.before, input.after),
    });
  } catch (err) {
    console.error('[api/users] audit write failed:', err instanceof Error ? err.message : err);
  }
}
