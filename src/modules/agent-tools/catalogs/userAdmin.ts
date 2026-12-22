/**
 * Staff-user administration: add a login, change one, remove one.
 *
 * These sit in the service-only scope for the same reason the partner tools do: no in-POS assistant
 * turn is offered a user screen, and the bridge reaches them only when a token names them. All three
 * carry `serviceAdminOnly`, so a token that mints a branch-staff identity is refused before the route
 * runs, and `requiresApproval`, so the owner has to approve one before it commits.
 *
 * ## The password
 *
 * The user routes take a password, and a bridge call carries its arguments through the audit path.
 * The bridge stores no argument values, only a hash of the canonical argument object - but a hash of
 * a password is still a password fingerprint: a short one falls to an offline dictionary, and two
 * calls that carried the same one produce the same hash. So `user_create` and `user_update` declare
 * `password` as a `secretField`, and the bridge replaces it with a marker *before* hashing. The
 * audit row can still prove two calls sent the same role, name and shift; it cannot be turned back
 * into the password, and it does not say whether two calls used the same one.
 *
 * The password also never comes back: the routes answer with the user as the API shows it, and
 * `readUserView` does not select the password column at all, so neither the response nor the
 * before/after pair in the trail can carry it.
 *
 * ## Shift
 *
 * None of these routes has a shift gate, and a staff login is not money, so `shiftRequired` is false:
 * a token cannot open a shift for itself, and requiring one would mean the owner has to be clocked in
 * at the POS before the bot can add a barber's login.
 */
import type { AgentToolDefinition } from '../types';

const USERS_PAGE = '/admin/users';

const userLevelField = {
  name: 'userLevel',
  type: 'enum' as const,
  required: false,
  enumValues: ['user', 'admin'] as const,
  description: 'Login level: user (POS only) or admin. Defaults to user on create.',
};

export const USER_ADMIN_TOOL_CATALOG: readonly AgentToolDefinition[] = [
  {
    name: 'user_create',
    title: 'إضافة مستخدم',
    description:
      'Create a staff login: name, login name, password, level and shift. The user is granted access to every active branch so they can switch branches, exactly as the users screen does. dryRun returns the projected user and whether the login name is already taken, writing nothing. Admin only.',
    method: 'POST',
    routePath: '/api/users',
    routeModule: '@/app/api/users/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'userName', type: 'string', required: true, maxLength: 50, description: 'Display name of the staff member' },
      { name: 'loginName', type: 'string', required: true, maxLength: 50, description: 'Login name, unique across the system' },
      { name: 'password', type: 'string', required: true, maxLength: 128, description: 'Password for the new login. Never stored in the audit trail.' },
      userLevelField,
      { name: 'shiftId', type: 'integer', required: false, minimum: 1, maximum: 1000, description: 'Shift id from the shift list, default 1' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = validate and return the projected user, write nothing' },
    ],
    // The route reads the screen's own field names, and the branch comes from the call envelope:
    // runServiceToolCall drops any branchId a tool declares, so sending one would be a lie.
    bodyMap: (values) => ({
      UserName: values.userName,
      loginName: values.loginName,
      Password: values.password,
      ...(values.userLevel ? { UserLevel: values.userLevel } : {}),
      ...(values.shiftId ? { ShiftID: Number(values.shiftId) } : {}),
      ...(values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
    }),
    checks: [{ kind: 'tenant_session' }, { kind: 'admin' }],
    scope: 'tenant',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    shiftRequired: false,
    secretFields: ['password'],
    useCase: 'إضافة مستخدم جديد للبوت من غير شاشة',
  },
  {
    name: 'user_update',
    title: 'تعديل مستخدم',
    description:
      'Change one staff login: display name, login name, password, level or shift. Send only the fields that change; the route refuses a call that changes nothing. dryRun returns the before/after without writing. Admin only.',
    method: 'PUT',
    routePath: '/api/users/[id]',
    routeModule: '@/app/api/users/[id]/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'User id' },
    ],
    query: [],
    body: [
      { name: 'userName', type: 'string', required: false, maxLength: 50, description: 'New display name' },
      { name: 'loginName', type: 'string', required: false, maxLength: 50, description: 'New login name, unique across the system' },
      { name: 'password', type: 'string', required: false, maxLength: 128, description: 'New password. Never stored in the audit trail.' },
      userLevelField,
      { name: 'shiftId', type: 'integer', required: false, minimum: 1, maximum: 1000, description: 'New shift id' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = validate and return before/after, write nothing' },
    ],
    bodyMap: (values) => ({
      ...(values.userName ? { UserName: values.userName } : {}),
      ...(values.loginName ? { loginName: values.loginName } : {}),
      ...(values.password ? { Password: values.password } : {}),
      ...(values.userLevel ? { UserLevel: values.userLevel } : {}),
      ...(values.shiftId ? { ShiftID: Number(values.shiftId) } : {}),
      ...(values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
    }),
    checks: [{ kind: 'tenant_session' }, { kind: 'admin' }],
    scope: 'tenant',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    shiftRequired: false,
    secretFields: ['password'],
    useCase: 'تعديل بيانات أو صلاحية أو باسورد مستخدم',
  },
  {
    name: 'user_restore',
    title: 'استعادة مستخدم',
    description:
      'Bring back a staff login that was removed. Delete is a soft delete and this is the way back: the row keeps its login name, level and branch access, so a restore needs no other call. Restoring a login that is still active is a no-op that says so. dryRun returns the before/after without writing. Admin only.',
    method: 'POST',
    routePath: '/api/users/[id]/restore',
    routeModule: '@/app/api/users/[id]/restore/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'User id' },
    ],
    query: [],
    body: [
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = return the before/after, write nothing' },
    ],
    bodyMap: (values) => (values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
    checks: [{ kind: 'tenant_session' }, { kind: 'admin' }],
    scope: 'tenant',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    shiftRequired: false,
    useCase: 'استعادة مستخدم محذوف بالغلط',
  },
  {
    name: 'user_delete',
    title: 'حذف مستخدم',
    description:
      'Remove a staff login. The row is soft-deleted (isDeleted = 1), never dropped, and user_restore brings it back. Refused for the account the call runs as, and for the last admin in the tenant. dryRun returns the row it would remove without writing. Admin only.',
    method: 'DELETE',
    routePath: '/api/users/[id]',
    routeModule: '@/app/api/users/[id]/route',
    pathParams: [
      { name: 'id', type: 'integer', required: true, minimum: 1, description: 'User id' },
    ],
    query: [],
    body: [
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = return the row that would be removed, write nothing' },
    ],
    bodyMap: (values) => (values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
    checks: [{ kind: 'tenant_session' }, { kind: 'admin' }],
    scope: 'tenant',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    shiftRequired: false,
    useCase: 'إيقاف مستخدم (حذف ناعم)',
  },
];
