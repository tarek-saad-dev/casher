import type { buildProvenance } from './receiptProvenance';

type TraceItem = ReturnType<typeof buildProvenance>[number];

export function getSettlementHeaderReference(item: TraceItem): number | null {
  if (!item.available) return null;
  const evidence = item.settlementHeader;
  return evidence?.kind === 'employee-settlement-header' && evidence.scope === 'origin-only'
    && typeof evidence.referenceId === 'number' && Number.isSafeInteger(evidence.referenceId)
    && evidence.referenceId > 0 ? evidence.referenceId : null;
}

export function receiptProvenanceCsv(items: TraceItem[], branchId: number, applied: URLSearchParams): string {
    const quote = (value: string | number | boolean | null | undefined) => {
      const text = String(value ?? '');
      return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text).replaceAll('"', '""') + '"';
    };
    const rows = items.map(item => [
      branchId, applied.get('dateFrom'), applied.get('dateTo'), applied.get('newDay'),
      item.id, item.available, item.canonicalCategory, item.registryCount, item.registryId, item.registryKind,
      item.ledgerCount, item.ledgerId, item.ledgerKind, item.deductionCandidate?.count, item.deductionCandidate?.reciprocalCandidateId, item.payrollMirror?.referenceId, item.payrollMirror?.outgoingId, item.payrollProbed,
      getSettlementHeaderReference(item), getSettlementHeaderReference(item) ? 'origin-only' : '',
    ].map(quote).join(','));
    return '\uFEFFالفرع,من,إلى,يوم العمل,الحركة,متاحة,التصنيف,عدد قيود المصدر,معرف قيد المصدر,إشارة المصدر,عدد قيود الدفتر,معرف قيد الدفتر,نوع قيد الدفتر,عدد مرشحي المعادلة غير المثبتين,رقم مرشح غير مثبت,معرف قيد اليومية,طرف اليومية المقابل,تم فحص اليومية,رقم مرجع التسوية المثبت,نطاق إثبات التسوية (المصدر فقط)\r\n' + rows.join('\r\n');
}
