const categories = ['معادلة','تبس','تمويل من موظف','رد سلفة','إيراد آخر للمحل','تحصيل غير ربحي','تحويل بين طرق الدفع'];
const ledgerKinds = ['tip', 'advance_repayment', 'employee_funding'];
const registryKinds = ['registered-income', 'registered-transfer', 'other-registry'];
const positiveInt = (x: unknown) => Number.isSafeInteger(Number(x)) && Number(x) > 0 ? Number(x) : null;
export function parseTraceIds(raw: string | null): number[] | null | false {
  if (raw === null) return null;
  if (!/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,19}$/.test(raw)) return false;
  const ids = raw.split(',').map(Number);
  return ids.length === new Set(ids).size && ids.every(x => x <= 2147483647) ? ids : false;
}
export function buildProvenance(ids: number[], input: Array<{ id: number }>, candidates: Record<string,unknown>[] = [], payrollProbed = false) {
  const list = new Map(input.map(row => [row.id, row as Record<string,unknown>]));
  const candidateMap = new Map(candidates.map(row => [Number(row.movementId), row]));
  return ids.map(id => {
    const row = list.get(id), c = candidateMap.get(id);
    if (!row) return { id, available: false as const };
    const registryCount = Number(row.registryCount) || 0, ledgerCount = Number(row.ledgerCount) || 0;
    return {
      id, available: true as const,
      canonicalCategory: categories.includes(String(row.canonicalCategory)) ? String(row.canonicalCategory) : null,
      registryCount, registryId: registryCount === 1 ? positiveInt(row.registryId) : null,
      registryKind: registryCount === 1 && registryKinds.includes(String(row.registryKind)) ? String(row.registryKind) : null,
      ledgerCount, ledgerId: ledgerCount === 1 ? positiveInt(row.exactLedgerId) : null,
      ledgerKind: ledgerCount === 1 && ledgerKinds.includes(String(row.exactLedgerKind)) ? String(row.exactLedgerKind) : null,
      payrollMirror: payrollProbed && positiveInt(row.PayrollId) && positiveInt(row.PayrollPeerId)
        ? { kind: 'legacy-payroll-mirror' as const, referenceId: positiveInt(row.PayrollId), outgoingId: positiveInt(row.PayrollPeerId) }
        : null,
      payrollProbed,
      settlementHeader: positiveInt(row.SettlementHeaderId) ? { kind: 'employee-settlement-header' as const,
        referenceId: positiveInt(row.SettlementHeaderId), scope: 'origin-only' as const } : null,
      deductionCandidate: c ? { count: Number(c.candidateCount) || 0,
        reciprocalCandidateId: positiveInt(c.reciprocalCandidateId), proven: false as const } : null,
    };
  });
}
