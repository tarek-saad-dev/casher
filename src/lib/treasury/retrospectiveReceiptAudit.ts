import { positiveDriverId } from './positiveDriverId';
import { PROVEN_CASH_IN_SOURCE_LABELS, type ProvenCashInKind } from './professionalCashInGroups';

export const RECEIPT_AUDIT_POLICY = 'retrospective-v1';
export const AUDIT_TREATMENT_LABELS = {
  ...PROVEN_CASH_IN_SOURCE_LABELS,
  'sale-unchanged': 'تحصيل فاتورة كما هو',
  'internal-payment-transfer': 'تحويل بين طرق دفع',
  'deduction-offset-review': 'معادلة تحتاج مراجعة',
  'employee-mirror-review': 'قيد موظف يحتاج مراجعة',
  'transfer-review': 'تحويل أو تسوية تحتاج مراجعة',
  'recorded-unchanged': 'تصنيف مسجل بلا اقتراح تغيير',
  'unresolved-review': 'حركة تحتاج مراجعة',
} as const;
type AuditTreatment = keyof typeof AUDIT_TREATMENT_LABELS;
export type AuditEvidence = { kind: 'cash-peer' | 'ledger-credit' | 'settlement'; id: number };
export type ReceiptAuditRow = {
  id: number; date: string; businessDate: string | null; categoryId: number | null; methodId: number | null;
  amountCents: number; recordedCode: 'sale' | 'card-sale' | 'income' | 'other';
  recordedBucket: 'invoice' | 'employee-mirror' | 'coded-category' | 'unclassified';
  treatment: AuditTreatment; status: 'verified' | 'review' | 'unchanged'; evidence: AuditEvidence | null;
};
export type ReceiptAuditInput = {
  id: number; receiptDate: string; businessDate: string | null; categoryId: number | null; methodId: number | null;
  amount: unknown; recordedInvoiceType: string | null; scopedCategory: number | boolean;
  deductionOffsetCandidate: number | boolean; legacyPayrollMirror: number | boolean; mappedEmployeeReceipt: number | boolean;
  employeeReceiptCandidate: number | boolean;
  possibleOperationalSettlement: number | boolean; possiblePaymentTransfer: number | boolean;
  proofKind: string | null; transferPeerId: number | null; ledgerId: number | null; settlementId: number | string | null;
  scopeCount: number; scopeTotal: unknown; snapshotTime: string;
};
const id = (n: number | null) => Number.isSafeInteger(n) && Number(n) > 0 ? Number(n) : null;
function cents(value: unknown): number | null {
  if (value === null || value === '' || (typeof value !== 'number' && typeof value !== 'string')) return null;
  const converted = Math.round(Number(value) * 100);
  return Number.isSafeInteger(converted) ? converted : null;
}
export function buildReceiptAudit(input: ReceiptAuditInput[]) {
  const rows: ReceiptAuditRow[] = [];
  const seen = new Set<number>();
  let totalCents = 0;
  const first = input[0];
  const expected = first ? cents(first.scopeTotal) : 0;
  if (first && (first.scopeCount !== input.length || expected === null)) return null;
  for (const raw of input) {
    const cashId = id(raw.id), amountCents = cents(raw.amount);
    if (!cashId || amountCents === null || seen.has(cashId)
      || raw.scopeCount !== input.length || cents(raw.scopeTotal) !== expected
      || !/^\d{4}-\d{2}-\d{2}$/.test(raw.receiptDate)) return null;
    seen.add(cashId);
    totalCents += amountCents;
    if (!Number.isSafeInteger(totalCents)) return null;
    const recordedCode = raw.recordedInvoiceType === 'مبيعات' ? 'sale' : raw.recordedInvoiceType === 'مبيعات بالكارت'
      ? 'card-sale' : raw.recordedInvoiceType === 'ايرادات' ? 'income' : 'other';
    const invoice = recordedCode === 'sale' || recordedCode === 'card-sale';
    const recordedBucket = invoice ? 'invoice'
      : raw.legacyPayrollMirror || raw.mappedEmployeeReceipt ? 'employee-mirror'
      : raw.scopedCategory ? 'coded-category' : 'unclassified';
    const proof = raw.proofKind && Object.hasOwn(PROVEN_CASH_IN_SOURCE_LABELS, raw.proofKind)
      ? raw.proofKind as ProvenCashInKind : null;
    const peer = id(raw.transferPeerId), linkedLedger = id(raw.ledgerId), linkedSettlement = positiveDriverId(raw.settlementId);
    let treatment: AuditTreatment = 'recorded-unchanged', status: ReceiptAuditRow['status'] = 'unchanged';
    let evidence: AuditEvidence | null = null;
    if (invoice) treatment = 'sale-unchanged';
    else if (raw.deductionOffsetCandidate) { treatment = 'deduction-offset-review'; status = 'review'; }
    else if (peer && peer !== cashId && !proof && amountCents > 0) {
      treatment = 'internal-payment-transfer'; status = 'verified'; evidence = { kind: 'cash-peer', id: peer };
    } else if (proof && !peer && amountCents > 0) {
      const reference = proof === 'employee-tips' || proof === 'employee-funding' ? linkedLedger
        : proof === 'employee-cash-settlements' ? linkedSettlement : null;
      const requiresReference = proof === 'employee-tips' || proof === 'employee-funding' || proof === 'employee-cash-settlements';
      if (requiresReference && !reference) { treatment = 'unresolved-review'; status = 'review'; }
      else {
        treatment = proof; status = 'verified';
        if (reference) evidence = { kind: proof === 'employee-cash-settlements' ? 'settlement' : 'ledger-credit', id: reference };
      }
    } else if (peer || raw.possibleOperationalSettlement || raw.possiblePaymentTransfer) {
      treatment = 'transfer-review'; status = 'review';
    } else if (recordedBucket === 'employee-mirror' || raw.employeeReceiptCandidate) { treatment = 'employee-mirror-review'; status = 'review'; }
    else if (!raw.scopedCategory || amountCents <= 0) { treatment = 'unresolved-review'; status = 'review'; }
    rows.push({ id: cashId, date: raw.receiptDate,
      businessDate: /^\d{4}-\d{2}-\d{2}$/.test(raw.businessDate ?? '') ? raw.businessDate : null,
      categoryId: raw.scopedCategory ? id(raw.categoryId) : null, methodId: id(raw.methodId), amountCents,
      recordedCode, recordedBucket, treatment, status, evidence });
  }
  if (totalCents !== expected) return null;
  const totals = rows.reduce((all, row) => {
    all[row.status].count++; all[row.status].cents += row.amountCents;
    return all;
  }, { verified: { count: 0, cents: 0 }, review: { count: 0, cents: 0 }, unchanged: { count: 0, cents: 0 } });
  return { rows, totalCents, totals, count: rows.length, snapshotTime: first?.snapshotTime ?? null };
}
