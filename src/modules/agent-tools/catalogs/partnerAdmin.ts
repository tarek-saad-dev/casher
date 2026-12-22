/**
 * Partner administration tools: the share rows a branch splits its net by, the manual adjustments
 * the partner report applies before a partner sees it, and the management fee.
 *
 * They live in the service-only scope for the same reason `service_admin` does: no in-POS assistant
 * turn is offered a partner screen, and the bridge reaches these only when a token names them. The
 * writes carry `serviceAdminOnly`, so a token that mints a branch-staff identity is refused before
 * the route runs, and `requiresApproval`, so the owner has to approve one before it commits.
 *
 * Every write declares `dryRunSupported`: the route honours `dryRun: true` by running the same
 * validation and returning the before/after it would produce, writing nothing. The bridge lets a
 * dry run past the approval and open-shift gates for that reason, and audits it either way.
 */
import type { AgentToolDefinition } from '../types';

const PARTNER_PAGE = '/admin/partners';
const OVERRIDES_PAGE = '/admin/reports/partners-overrides';

export const PARTNER_ADMIN_TOOL_CATALOG: readonly AgentToolDefinition[] = [
  {
    name: 'partner_shares_list',
    title: 'نسب الشركاء',
    description:
      'Read the partner share rows that are effective on a date: who is a partner, their percentage, the period, and whether the set totals 100%. The branch comes from the call envelope.',
    method: 'GET',
    routePath: '/api/admin/partners/shares',
    routeModule: '@/app/api/admin/partners/shares/route',
    pathParams: [],
    query: [
      { name: 'on', type: 'date', required: false, description: 'Date the shares are read on (YYYY-MM-DD), default today' },
    ],
    checks: [{ kind: 'page', pagePath: PARTNER_PAGE }],
    scope: 'branch',
    risk: 'read',
    useCase: 'قراءة نسب الشركاء الفعّالة في فرع وتاريخ',
  },
  {
    name: 'partner_share_create',
    title: 'إضافة نسبة شريك',
    description:
      'Open a new share period for a partner in a branch: code, name, percent, from (and optional to). Refuses an overlap with the same partner. dryRun returns the before/after without writing.',
    method: 'POST',
    routePath: '/api/admin/partners/shares',
    routeModule: '@/app/api/admin/partners/shares/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'partnerCode', type: 'string', required: true, maxLength: 50, description: 'Partner code, e.g. P1' },
      { name: 'partnerName', type: 'string', required: true, maxLength: 100, description: 'Partner display name' },
      { name: 'sharePercent', type: 'string', required: true, maxLength: 12, description: 'Percent of the net, e.g. 25 or 12.5' },
      { name: 'effectiveFrom', type: 'date', required: true, description: 'First day the share counts (YYYY-MM-DD)' },
      { name: 'effectiveTo', type: 'date', required: false, description: 'Last day the share counts (YYYY-MM-DD), empty = open' },
      { name: 'partnerUserId', type: 'integer', required: false, minimum: 1, description: 'Partner login user id, when one is linked' },
      { name: 'notes', type: 'string', required: false, maxLength: 250, description: 'Note kept on the row' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = validate and return before/after, write nothing' },
      { name: 'acknowledgeInvalidTotal', type: 'boolean', required: false, description: 'true = allow a step that leaves the set short of 100% (a rebalance in more than one call)' },
    ],
    bodyMap: (values) => ({
      partnerCode: values.partnerCode,
      partnerName: values.partnerName,
      sharePercent: Number(values.sharePercent),
      effectiveFrom: values.effectiveFrom,
      ...(values.effectiveTo ? { effectiveTo: values.effectiveTo } : {}),
      ...(values.partnerUserId ? { partnerUserId: Number(values.partnerUserId) } : {}),
      ...(values.notes ? { notes: values.notes } : {}),
      ...(values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
      ...(values.acknowledgeInvalidTotal ? { acknowledgeInvalidTotal: values.acknowledgeInvalidTotal === 'true' } : {}),
    }),
    checks: [{ kind: 'page', pagePath: PARTNER_PAGE }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    useCase: 'إضافة شريك أو فترة نسبة جديدة',
  },
  {
    name: 'partner_share_update',
    title: 'تعديل نسبة شريك',
    description:
      'Change one share period: percent, partner name, note, or the end date. dryRun returns the before/after without writing.',
    method: 'PATCH',
    routePath: '/api/admin/partners/shares',
    routeModule: '@/app/api/admin/partners/shares/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'branchPartnerShareId', type: 'integer', required: true, minimum: 1, description: 'Row id from partner_shares_list' },
      { name: 'sharePercent', type: 'string', required: false, maxLength: 12, description: 'New percent, e.g. 25 or 12.5' },
      { name: 'partnerName', type: 'string', required: false, maxLength: 100, description: 'New display name' },
      { name: 'effectiveTo', type: 'date', required: false, description: 'New last day (YYYY-MM-DD)' },
      { name: 'notes', type: 'string', required: false, maxLength: 250, description: 'New note' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = validate and return before/after, write nothing' },
      { name: 'acknowledgeInvalidTotal', type: 'boolean', required: false, description: 'true = allow a step that leaves the set short of 100%' },
    ],
    bodyMap: (values) => ({
      branchPartnerShareId: Number(values.branchPartnerShareId),
      ...(values.sharePercent ? { sharePercent: Number(values.sharePercent) } : {}),
      ...(values.partnerName ? { partnerName: values.partnerName } : {}),
      ...(values.effectiveTo ? { effectiveTo: values.effectiveTo } : {}),
      ...(values.notes ? { notes: values.notes } : {}),
      ...(values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
      ...(values.acknowledgeInvalidTotal ? { acknowledgeInvalidTotal: values.acknowledgeInvalidTotal === 'true' } : {}),
    }),
    checks: [{ kind: 'page', pagePath: PARTNER_PAGE }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    useCase: 'تعديل نسبة أو اسم أو نهاية فترة شريك',
  },
  {
    name: 'partner_share_end',
    title: 'إنهاء نسبة شريك',
    description:
      'End a share period on a date: the partner stops counting from the day after. dryRun returns the before/after without writing.',
    method: 'DELETE',
    routePath: '/api/admin/partners/shares',
    routeModule: '@/app/api/admin/partners/shares/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'branchPartnerShareId', type: 'integer', required: true, minimum: 1, description: 'Row id from partner_shares_list' },
      { name: 'effectiveTo', type: 'date', required: true, description: 'Last day the share still counts (YYYY-MM-DD)' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = validate and return before/after, write nothing' },
      { name: 'acknowledgeInvalidTotal', type: 'boolean', required: false, description: 'true = allow a step that leaves the set short of 100%' },
    ],
    bodyMap: (values) => ({
      branchPartnerShareId: Number(values.branchPartnerShareId),
      effectiveTo: values.effectiveTo,
      ...(values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
      ...(values.acknowledgeInvalidTotal ? { acknowledgeInvalidTotal: values.acknowledgeInvalidTotal === 'true' } : {}),
    }),
    checks: [{ kind: 'page', pagePath: PARTNER_PAGE }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    useCase: 'إنهاء فترة شريك في تاريخ',
  },
  {
    name: 'admin_partners_overrides_save',
    title: 'حفظ تعديلات تقرير الشركاء',
    description:
      'Save the manual employee adjustments the partner report applies for a month. The entries replace the month whole set, so read admin_partners_overrides_list first and send every entry that must survive, not just the one being changed. The save is refused when the revision has moved. dryRun returns the before/after without writing.',
    method: 'PUT',
    routePath: '/api/admin/reports/partners-overrides',
    routeModule: '@/app/api/admin/reports/partners-overrides/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'year', type: 'integer', required: true, minimum: 2000, maximum: 2100, description: 'Calendar year' },
      { name: 'month', type: 'integer', required: true, minimum: 1, maximum: 12, description: 'Month 1-12' },
      { name: 'revision', type: 'string', required: true, maxLength: 100, description: 'Revision from admin_partners_overrides_list' },
      { name: 'entries', type: 'string', required: true, maxLength: 8000, description: 'JSON array of {employeeId, actualRevenue?, salaryAndTarget?, advanceExcess?, note?}' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = validate and return before/after, write nothing' },
    ],
    bodyMap: (values) => ({
      year: Number(values.year),
      month: Number(values.month),
      revision: values.revision,
      entries: JSON.parse(values.entries),
      ...(values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
    }),
    checks: [
      { kind: 'page', pagePath: OVERRIDES_PAGE },
      { kind: 'active_branch' },
    ],
    scope: 'branch',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    useCase: 'حفظ التعديلات اليدوية اللي الشريك بيشوفها',
  },
  {
    name: 'partner_fee_get',
    title: 'رسوم الإدارة',
    description:
      'Read the management fee the partner settlement deducts for a report month, where it came from (a configured period or the built-in rule), and every period configured for the branch. The branch comes from the call envelope.',
    method: 'GET',
    routePath: '/api/admin/partners/fee',
    routeModule: '@/app/api/admin/partners/fee/route',
    pathParams: [],
    query: [
      { name: 'year', type: 'integer', required: false, minimum: 2000, maximum: 2100, description: 'Calendar year' },
      { name: 'month', type: 'integer', required: false, minimum: 1, maximum: 12, description: 'Month 1-12' },
    ],
    checks: [{ kind: 'page', pagePath: PARTNER_PAGE }],
    scope: 'branch',
    risk: 'read',
    useCase: 'قراءة نسبة رسوم الإدارة وفتراتها',
  },
  {
    name: 'partner_fee_set',
    title: 'تحديد رسوم الإدارة',
    description:
      'Set the management fee from a date: opens a period and, unless closePrevious is false, ends the open period the day before, so a change is one call. dryRun returns what would be created and closed without writing.',
    method: 'POST',
    routePath: '/api/admin/partners/fee',
    routeModule: '@/app/api/admin/partners/fee/route',
    pathParams: [],
    query: [],
    body: [
      { name: 'feePercent', type: 'string', required: true, maxLength: 12, description: 'Percent deducted before the split, e.g. 7.5' },
      { name: 'effectiveFrom', type: 'date', required: true, description: 'First day the fee applies (YYYY-MM-DD)' },
      { name: 'effectiveTo', type: 'date', required: false, description: 'Last day (YYYY-MM-DD), empty = open' },
      { name: 'closePrevious', type: 'boolean', required: false, description: 'false = leave the open period alone (default true)' },
      { name: 'notes', type: 'string', required: false, maxLength: 250, description: 'Why the fee changed' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'true = validate and return before/after, write nothing' },
    ],
    bodyMap: (values) => ({
      feePercent: Number(values.feePercent),
      effectiveFrom: values.effectiveFrom,
      ...(values.effectiveTo ? { effectiveTo: values.effectiveTo } : {}),
      ...(values.closePrevious ? { closePrevious: values.closePrevious === 'true' } : {}),
      ...(values.notes ? { notes: values.notes } : {}),
      ...(values.dryRun ? { dryRun: values.dryRun === 'true' } : {}),
    }),
    checks: [{ kind: 'page', pagePath: PARTNER_PAGE }],
    scope: 'branch',
    risk: 'write',
    requiresApproval: true,
    serviceAdminOnly: true,
    dryRunSupported: true,
    useCase: 'تحديد نسبة رسوم الإدارة من تاريخ',
  },
];
