import { AUDIT_TREATMENT_LABELS, type ReceiptAuditRow } from './retrospectiveReceiptAudit';

const quoted = (input: string) => '"' + (/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(input) ? "'" + input : input).replaceAll('"', '""') + '"';
type Snapshot = {
  rows: ReceiptAuditRow[]; branchId: number; policy: string; snapshotTime: string; classifiedProfitEnabled: boolean;
  scope: { dateFrom: string | null; dateTo: string | null; newDay: string | null; cashierFilterApplied: boolean;
    shiftMoveId: number | null; method: number | 'unassigned' | null };
};
export function receiptAuditCsv(snapshot: Snapshot) {
  const { scope } = snapshot;
  return '\uFEFF' + [
    ['الفرع', 'من', 'إلى', 'يوم العمل المحدد', 'الوردية المحددة', 'فلتر الكاشير', 'طريقة الدفع المحددة',
      'وقت القراءة UTC', 'نسخة القاعدة', 'علم تصنيف الأرباح', 'رقم الحركة', 'تاريخ الوارد', 'يوم العمل', 'معرف التصنيف',
      'معرف طريقة الدفع', 'الوارد', 'نوع القيد', 'التصنيف المسجل', 'المقترح', 'حالة الإثبات', 'نوع المرجع', 'رقم المرجع']
      .map(quoted).join(','),
    ...snapshot.rows.map(row => [
      snapshot.branchId, quoted(scope.dateFrom ?? ''), quoted(scope.dateTo ?? ''), quoted(scope.newDay ?? ''),
      scope.shiftMoveId ?? '', quoted(scope.cashierFilterApplied ? 'مفعّل' : 'غير مفعّل'), typeof scope.method === 'string' ? quoted(scope.method) : scope.method ?? '',
      quoted(snapshot.snapshotTime), quoted(snapshot.policy), quoted(String(snapshot.classifiedProfitEnabled)),
      row.id, quoted(row.date), quoted(row.businessDate ?? ''), row.categoryId ?? '', row.methodId ?? '',
      (row.amountCents / 100).toFixed(2), quoted(row.recordedCode), quoted(row.recordedBucket),
      quoted(AUDIT_TREATMENT_LABELS[row.treatment]), quoted(row.status), quoted(row.evidence?.kind ?? ''), row.evidence?.id ?? '',
    ].join(',')),
  ].join('\r\n') + '\r\n';
}
