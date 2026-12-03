/** Pure current-month salary correction planner. No database or clock access. */
export type MonthlyPlan = {
  planId: number; branchId: number; payType: string; monthlySalary: number | null;
  effectiveFrom: string; effectiveTo: string | null;
};
export type SalaryBranch = { branchId: number; enabled: boolean; monthlySalary: number };
export type SalarySegment = { branchId: number; monthlySalary: number; effectiveFrom: string; effectiveTo: string | null };

export function planCurrentMonthSalaryCorrection(
  today: string, effectiveFrom: string, plans: MonthlyPlan[], branches: SalaryBranch[],
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || effectiveFrom !== today.slice(0, 7) + '-01') {
    throw new Error('التعديل الشهري متاح من أول الشهر الجاري فقط');
  }
  const [year, month] = today.split('-').map(Number);
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const prior = new Date(Date.parse(effectiveFrom) - 86400000).toISOString().slice(0, 10);
  const overlapping = plans.filter(p => p.effectiveFrom < next && (!p.effectiveTo || p.effectiveTo >= effectiveFrom));
  const seen = new Set<number>();
  for (const p of overlapping) {
    if (p.payType !== 'monthly' || p.monthlySalary == null || p.monthlySalary <= 0 ||
        p.effectiveFrom > effectiveFrom || (p.effectiveTo && p.effectiveTo < last) ||
        seen.has(p.branchId)) {
      throw new Error('يوجد تغيير أو تداخل في اتفاقيات الشهر؛ يلزم مراجعة الاتفاقية قبل التصحيح');
    }
    seen.add(p.branchId);
    if ((!p.effectiveTo || p.effectiveTo >= next) && plans.some(q => q.planId !== p.planId &&
      q.branchId === p.branchId && q.effectiveFrom >= next &&
      (!p.effectiveTo || q.effectiveFrom <= p.effectiveTo))) {
      throw new Error('يوجد تداخل في اتفاقيات الفترات القادمة');
    }
  }
  if (!overlapping.length) throw new Error('لا توجد اتفاقية شهرية سارية من بداية الشهر');
  if (new Set(branches.map(b => b.branchId)).size !== branches.length ||
      branches.some(b => !Number.isSafeInteger(b.branchId) || b.branchId <= 0 ||
        (b.enabled && (!Number.isFinite(b.monthlySalary) || b.monthlySalary <= 0 ||
          b.monthlySalary > 100000000 || Math.abs(b.monthlySalary * 100 - Math.round(b.monthlySalary * 100)) > 0.0001)))) {
    throw new Error('راجع قيم المرتبات والفروع');
  }
  const enabled = branches.filter(b => b.enabled);
  if (!enabled.length) throw new Error('فعّل راتب فرع واحد على الأقل');
  const requested = new Map(enabled.map(b => [b.branchId, b.monthlySalary]));
  const unchanged = overlapping.length === enabled.length && overlapping.every(p => requested.get(p.branchId) === p.monthlySalary);
  const shorten = overlapping.filter(p => p.effectiveFrom < effectiveFrom).map(p => ({ planId: p.planId, effectiveTo: prior }));
  const deactivate = overlapping.filter(p => p.effectiveFrom === effectiveFrom).map(p => p.planId);
  const restore: SalarySegment[] = overlapping.filter(p => !p.effectiveTo || p.effectiveTo >= next).map(p => ({
    branchId: p.branchId, monthlySalary: p.monthlySalary!, effectiveFrom: next, effectiveTo: p.effectiveTo,
  }));
  const replacement: SalarySegment[] = enabled.map(b => ({
    branchId: b.branchId, monthlySalary: b.monthlySalary, effectiveFrom, effectiveTo: last,
  }));
  return { month: effectiveFrom.slice(0, 7), last, unchanged, shorten, deactivate, restore, replacement,
    total: Math.round(enabled.reduce((sum, b) => sum + b.monthlySalary, 0) * 100) / 100 };
}
