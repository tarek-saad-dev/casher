import 'server-only';

/**
 * Optional disclosure only. Callers must supply server-resolved session gates and
 * live rows from canonical proof SQL for this exact scoped receipt (never HTTP
 * request data, category/notes, guessed matches, or a header-only origin trace).
 * Reuse the proof SQL predicates for the named kinds, not this policy to prove them.
 */
export type BeneficiaryViewer = {
  tenantId: string;
  activeBranchId: number;
  expectedBranchId: number;
  treasuryReportAllowed: boolean;
  treasuryEvidenceAllowed: boolean;
  hrPageAllowed: boolean;
  /** Only active, currently valid rows with explicit canViewReports. No legacy fallback. */
  reportGrantBranchIds: readonly number[];
};

export type ScopedBeneficiaryReceipt = {
  tenantId: string;
  branchId: number;
  receiptId: number;
  amountCents: number;
};

export type BeneficiaryProof = { scope: ScopedBeneficiaryReceipt; employeeId: number } & (
  | { kind: 'employee-tips' | 'employee-funding'; ledgerId: number }
  | { kind: 'employee-cash-settlement'; settlementId: number; sourceBranchId: number;
      sourceCashId: number; sourceLedgerId: number; destLedgerId: number }
);

type TenantEmployeeReader = (scope: { tenantId: string; employeeId: number }) => Promise<{
  tenantId: string;
  employeeId: number;
  displayName: string;
} | null>;

type DisclosedBeneficiary = { kind: BeneficiaryProof['kind']; displayName: string };

const positiveInt = (value: number) => Number.isSafeInteger(value) && value > 0;

/**
 * No HTTP endpoint, DB access or proof fallbacks here. The supplied reader must
 * query only the authorized employee in the requested tenant. Null means omit
 * the person entirely, without weakening the underlying receipt report or audit.
 */
export async function readTreasuryBeneficiary(
  viewer: BeneficiaryViewer,
  receipt: ScopedBeneficiaryReceipt,
  proofs: readonly BeneficiaryProof[],
  readTenantEmployee: TenantEmployeeReader,
): Promise<DisclosedBeneficiary | null> {
  if (viewer.treasuryReportAllowed !== true || viewer.treasuryEvidenceAllowed !== true
    || viewer.hrPageAllowed !== true || !viewer.tenantId
    || viewer.tenantId !== receipt.tenantId || !positiveInt(receipt.branchId)
    || receipt.branchId !== viewer.activeBranchId || receipt.branchId !== viewer.expectedBranchId
    || !viewer.reportGrantBranchIds.includes(receipt.branchId)
    || !positiveInt(receipt.receiptId) || !positiveInt(receipt.amountCents) || proofs.length !== 1) return null;

  const proof = proofs[0];
  if (!proof || !positiveInt(proof.employeeId) || proof.scope.tenantId !== receipt.tenantId
    || proof.scope.branchId !== receipt.branchId || proof.scope.receiptId !== receipt.receiptId
    || proof.scope.amountCents !== receipt.amountCents) return null;

  switch (proof.kind) {
    case 'employee-tips':
    case 'employee-funding':
      if (!positiveInt(proof.ledgerId)) return null;
      break;
    case 'employee-cash-settlement':
      if (!positiveInt(proof.settlementId) || !positiveInt(proof.sourceBranchId)
        || proof.sourceBranchId === receipt.branchId || !viewer.reportGrantBranchIds.includes(proof.sourceBranchId)
        || !positiveInt(proof.sourceCashId) || proof.sourceCashId === receipt.receiptId
        || !positiveInt(proof.sourceLedgerId) || !positiveInt(proof.destLedgerId)
        || proof.sourceLedgerId === proof.destLedgerId) return null;
      break;
    default:
      return null;
  }

  try {
    const employee = await readTenantEmployee({ tenantId: receipt.tenantId, employeeId: proof.employeeId });
    if (!employee || employee.tenantId !== receipt.tenantId || employee.employeeId !== proof.employeeId
      || typeof employee.displayName !== 'string') return null;
    const displayName = employee.displayName.trim();
    if (!displayName || displayName.length > 160 || /[\p{Cc}\p{Cf}]/u.test(displayName)) return null;
    return { kind: proof.kind, displayName };
  } catch {
    return null;
  }
}
