'use client';

import { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { AlertCircle, Loader2, Plus, RotateCcw, Save, ExternalLink } from 'lucide-react';
import PageHeader from '@/components/shared/PageHeader';
import { AdminTableSkeleton } from '@/components/shared/AdminPageSkeleton';
import { Button, buttonVariants } from '@/components/ui/button';
import { usePermissions } from '@/components/providers/PermissionsProvider';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { ARABIC_MONTHS, REPORT_YEARS, formatPartnersCurrency } from '@/components/reports/partners/partnersReportUtils';
import {
  applyFieldAdjust,
  describeFieldAdjust,
  normalizeFieldAdjust,
  PARTNERS_FIELD_ADJUST_MODE_LABELS,
  type PartnersFieldAdjust,
  type PartnersFieldAdjustMode,
} from '@/lib/reports/partnersEmployeeOverrides';

interface ControlLive {
  shopRevenue: number | null;
  salaryAndTarget: number;
  advanceExcess: number;
  ledgerSalary: number;
  ledgerTarget: number;
}

interface ControlOverride {
  actualRevenue?: number | PartnersFieldAdjust;
  salaryAndTarget?: number | PartnersFieldAdjust;
  advanceExcess?: number | PartnersFieldAdjust;
  paidSalaryOrAdvance?: number;
  note?: string;
}

interface ControlEmployee {
  employeeId: number;
  employeeName: string;
  isServiceWorker: boolean;
  live: ControlLive;
  override: ControlOverride | null;
}

interface FieldFormState {
  mode: PartnersFieldAdjustMode;
  value: string;
}

interface FormRow {
  employeeId: number;
  employeeName: string;
  shopRevenue: FieldFormState;
  salaryAndTarget: FieldFormState;
  advanceExcess: FieldFormState;
  note: string;
  live: ControlLive;
}

interface OverridesResponse {
  year: number;
  month: number;
  monthKey: string;
  branchId: number;
  branchCode: string;
  branchName: string;
  employees: ControlEmployee[];
  revision: string;
  presetEmployees: Array<{ employeeId: number; label: string }>;
  catalog: Array<{ employeeId: number; employeeName: string }>;
}

const MODE_OPTIONS: PartnersFieldAdjustMode[] = [
  'live',
  'static',
  'subtract_pct',
  'keep_pct',
  'subtract_amt',
  'add_amt',
  'add_pct',
];

function parseMonthFromParams(value: string | null, fallback: number): number {
  const parsed = value ? parseInt(value, 10) : fallback;
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 12) return fallback;
  return parsed;
}

function parseYearFromParams(value: string | null, fallback: number): number {
  const parsed = value ? parseInt(value, 10) : fallback;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function liveFieldState(): FieldFormState {
  return { mode: 'live', value: '' };
}

function adjustToForm(raw: number | PartnersFieldAdjust | undefined): FieldFormState {
  const rule = normalizeFieldAdjust(raw);
  if (!rule) return liveFieldState();
  return { mode: rule.mode, value: String(rule.value) };
}

function formToAdjust(state: FieldFormState): PartnersFieldAdjust | undefined {
  if (state.mode === 'live') return undefined;
  const trimmed = state.value.trim();
  if (trimmed === '') return undefined;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return undefined;
  return { mode: state.mode, value: n };
}

function employeeToForm(emp: ControlEmployee): FormRow {
  const legacy = emp.override?.paidSalaryOrAdvance;
  const hasLegacy = legacy !== undefined && !normalizeFieldAdjust(emp.override?.salaryAndTarget) && !normalizeFieldAdjust(emp.override?.advanceExcess);
  return {
    employeeId: emp.employeeId,
    employeeName: emp.employeeName,
    shopRevenue: adjustToForm(emp.override?.actualRevenue),
    salaryAndTarget: adjustToForm(hasLegacy ? legacy : emp.override?.salaryAndTarget),
    advanceExcess: adjustToForm(hasLegacy ? 0 : emp.override?.advanceExcess),
    note: emp.override?.note ?? '',
    live: emp.live,
  };
}

function fieldIsActive(state: FieldFormState): boolean {
  return formToAdjust(state) !== undefined;
}

function valuePlaceholder(mode: PartnersFieldAdjustMode): string {
  switch (mode) {
    case 'static':
      return 'المبلغ الثابت';
    case 'subtract_pct':
    case 'keep_pct':
    case 'add_pct':
      return 'النسبة %';
    case 'subtract_amt':
    case 'add_amt':
      return 'المبلغ';
    default:
      return '';
  }
}

function PartnersOverridesPageContent() {
  const now = new Date();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { canSeePage } = usePermissions();

  const [year, setYear] = useState(() =>
    parseYearFromParams(searchParams.get('year'), now.getFullYear())
  );
  const [month, setMonth] = useState(() =>
    parseMonthFromParams(searchParams.get('month'), now.getMonth() + 1)
  );
  const [rows, setRows] = useState<FormRow[]>([]);
  const [catalog, setCatalog] = useState<OverridesResponse['catalog']>([]);
  const [presets, setPresets] = useState<OverridesResponse['presetEmployees']>([]);
  const [branchName, setBranchName] = useState('');
  const [snapshot, setSnapshot] = useState<{ branchId: number; revision: string; year: number; month: number } | null>(null);
  const requestId = useRef(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [addEmpId, setAddEmpId] = useState('');

  const syncUrl = useCallback((newYear: number, newMonth: number) => {
    router.replace(`${pathname}?year=${newYear}&month=${newMonth}`, { scroll: false });
  }, [pathname, router]);

  const fetchData = useCallback(async (targetYear: number, targetMonth: number) => {
    const id = ++requestId.current;
    setLoading(true);
    setSnapshot(null);
    setError('');
    setSuccess('');
    try {
      const res = await fetch(
        `/api/admin/reports/partners-overrides?year=${targetYear}&month=${targetMonth}`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'فشل تحميل الإعدادات');
      if (id !== requestId.current) return;
      const data = json as OverridesResponse;
      setSnapshot({ branchId: data.branchId, revision: data.revision, year: targetYear, month: targetMonth });
      setRows(data.employees.map(employeeToForm));
      setCatalog(data.catalog);
      setPresets(data.presetEmployees);
      setBranchName(data.branchName);
    } catch (err) {
      if (id === requestId.current) setError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    document.title = 'تعديل | نظام نقاط البيع';
  }, []);

  const yearParam = searchParams.get('year');
  const monthParam = searchParams.get('month');
  useEffect(() => {
    const urlYear = parseYearFromParams(yearParam, year);
    const urlMonth = parseMonthFromParams(monthParam, month);
    if (urlYear !== year) setYear(urlYear);
    if (urlMonth !== month) setMonth(urlMonth);
    fetchData(urlYear, urlMonth);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yearParam, monthParam]);

  const applyPeriod = (newYear: number, newMonth: number) => {
    if (saving || (newYear === year && newMonth === month)) return;
    ++requestId.current;
    setSnapshot(null);
    setLoading(true);
    setYear(newYear);
    setMonth(newMonth);
    syncUrl(newYear, newMonth);
  };

  const updateRow = (employeeId: number, patch: Partial<FormRow>) => {
    if (saving || loading) return;
    setRows((current) =>
      current.map((row) => (row.employeeId === employeeId ? { ...row, ...patch } : row))
    );
  };

  const updateField = (
    employeeId: number,
    key: 'shopRevenue' | 'salaryAndTarget' | 'advanceExcess',
    patch: Partial<FieldFormState>
  ) => {
    if (saving || loading) return;
    setRows((current) =>
      current.map((row) => {
        if (row.employeeId !== employeeId) return row;
        const next = { ...row[key], ...patch };
        if (patch.mode === 'live') next.value = '';
        return { ...row, [key]: next };
      })
    );
  };

  const resetRow = (employeeId: number) => {
    if (saving || loading) return;
    setRows((current) =>
      current.map((row) =>
        row.employeeId === employeeId
          ? {
              ...row,
              shopRevenue: liveFieldState(),
              salaryAndTarget: liveFieldState(),
              advanceExcess: liveFieldState(),
              note: '',
            }
          : row
      )
    );
  };

  const addEmployee = (employeeId: number) => {
    if (saving || loading) return;
    if (rows.some((row) => row.employeeId === employeeId)) return;
    const employee = catalog.find((e) => e.employeeId === employeeId);
    setRows((current) => [
      ...current,
      {
        employeeId,
        employeeName: employee?.employeeName ?? `موظف #${employeeId}`,
        shopRevenue: liveFieldState(),
        salaryAndTarget: liveFieldState(),
        advanceExcess: liveFieldState(),
        note: '',
        live: {
          shopRevenue: null,
          salaryAndTarget: 0,
          advanceExcess: 0,
          ledgerSalary: 0,
          ledgerTarget: 0,
        },
      },
    ]);
  };

  const addSelectedEmployee = () => {
    const employeeId = parseInt(addEmpId, 10);
    if (!employeeId) return;
    addEmployee(employeeId);
    setAddEmpId('');
  };

  const handleSave = async () => {
    if (saving || loading || !snapshot || snapshot.year !== year || snapshot.month !== month) return;
    const invalid = rows.some(row => [row.shopRevenue, row.salaryAndTarget, row.advanceExcess]
      .some(field => field.mode !== 'live' && !formToAdjust(field)));
    if (invalid) {
      setSuccess('');
      setError('أدخل قيمة صحيحة لكل تعديل أو اختر من النظام لإلغائه');
      return;
    }
    const id = ++requestId.current;
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const payload = {
        year,
        month,
        branchId: snapshot.branchId,
        revision: snapshot.revision,
        entries: rows.map((row) => ({
          employeeId: row.employeeId,
          actualRevenue: formToAdjust(row.shopRevenue),
          salaryAndTarget: formToAdjust(row.salaryAndTarget),
          advanceExcess: formToAdjust(row.advanceExcess),
          note: row.note.trim() || undefined,
        })),
      };

      const res = await fetch('/api/admin/reports/partners-overrides', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'فشل الحفظ');

      if (id !== requestId.current) return;
      const employees = (json.employees as ControlEmployee[] | undefined) ?? [];
      setSnapshot({ branchId: json.branchId, revision: json.revision, year, month });
      setRows(employees.map(employeeToForm));
      setSuccess('تم حفظ التعديلات — تقرير الشركاء هيتحسب بالقيم الجديدة');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء الحفظ');
    } finally {
      setSaving(false);
    }
  };

  const availableEmployees = catalog.filter(
    (emp) => !rows.some((row) => row.employeeId === emp.employeeId)
  );

  const overriddenCount = rows.filter((row) =>
    fieldIsActive(row.shopRevenue) ||
    fieldIsActive(row.salaryAndTarget) ||
    fieldIsActive(row.advanceExcess) ||
    row.note.trim() !== ''
  ).length;

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1500px] space-y-4 pb-4 sm:p-2 lg:space-y-6 lg:p-4" dir="rtl">
      <PageHeader
        title="تعديل"
        description="عدّل أرقام تقرير الشركاء أو اتركها من النظام مباشرة."
      >
        <Link
          href={`/admin/reports/partners?year=${year}&month=${month}`}
          className={buttonVariants({ variant: 'outline', className: 'w-full min-w-0 sm:w-auto border-border text-foreground hover:bg-muted gap-2' })}
        >
          <ExternalLink className="w-4 h-4" aria-hidden="true" />
          عرض تقرير الشركاء
        </Link>
        {canSeePage('/admin/reports/partners-real') && (
          <Link
            href={`/admin/reports/partners-real?year=${year}&month=${month}`}
            className={buttonVariants({ variant: 'outline', className: 'w-full min-w-0 sm:w-auto border-border text-foreground hover:bg-muted gap-2' })}
          >
            <ExternalLink className="w-4 h-4" aria-hidden="true" />
            عرض تقرير الشهر الحقيقي
          </Link>
        )}
      </PageHeader>

      <div className="rounded-xl border border-warning/20 bg-warning-soft p-3 text-sm leading-relaxed text-foreground space-y-1 sm:p-4">
        <p>
          مثال: ديناميك 10,000 + خصم نسبة 10% = 9,000 · أو خصم مبلغ 3,000 = 7,000 · أو رقم ثابت 8,500.
        </p>
        <p className="text-muted-foreground text-xs">
          التعديل يظهر في تقرير الشركاء فقط ولا يغيّر الخزنة أو دفتر الموظف.
          {branchName ? ` · الفرع الحالي: ${branchName}` : ''}
        </p>
      </div>

      <div className="grid min-w-0 grid-cols-2 items-end gap-3 rounded-xl border border-border/50 bg-card/50 p-3 md:flex md:flex-wrap md:p-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <label className="text-xs text-muted-foreground">الشهر</label>
          <Select dir="rtl" disabled={saving} value={String(month)} onValueChange={(v) => applyPeriod(year, parseInt(v, 10))}>
            <SelectTrigger aria-label="الشهر" className="w-full md:w-40 bg-muted border-border text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-card border-border">
              {ARABIC_MONTHS.map((name, index) => (
                <SelectItem key={index + 1} value={String(index + 1)} className="text-foreground">
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <label className="text-xs text-muted-foreground">السنة</label>
          <Select dir="rtl" disabled={saving} value={String(year)} onValueChange={(v) => applyPeriod(parseInt(v, 10), month)}>
            <SelectTrigger aria-label="السنة" className="w-full md:w-28 bg-muted border-border text-foreground">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-card border-border">
              {REPORT_YEARS.map((y) => (
                <SelectItem key={y} value={String(y)} className="text-foreground">
                  {y}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Button
          onClick={handleSave}
          disabled={saving || loading || !snapshot || snapshot.year !== year || snapshot.month !== month}
          className="col-span-2 w-full md:w-auto bg-warning hover:bg-warning/90 text-warning-foreground font-bold gap-2"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          حفظ وتطبيق على التقرير
        </Button>

        {!loading && (
          <span className="col-span-2 text-xs text-muted-foreground" role="status">
            {overriddenCount > 0 ? `${overriddenCount} موظف بتعديل` : 'كل الأرقام من النظام'}
          </span>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive-soft p-4 text-destructive text-sm break-words" role="alert">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {success && (
        <div className="rounded-xl border border-success/30 bg-success-soft p-4 text-success text-sm break-words" role="status">
          {success}
        </div>
      )}

      <div className="flex min-w-0 flex-wrap gap-2">
        {presets.map((preset) => (
          <Button
            key={preset.employeeId}
            type="button"
            variant="outline"
            size="sm"
            disabled={saving || loading || rows.some((row) => row.employeeId === preset.employeeId)}
            onClick={() => addEmployee(preset.employeeId)}
            className="max-w-full min-w-0 whitespace-normal border-border text-foreground"
          >
            <Plus className="w-3.5 h-3.5 ml-1" />
            إضافة {preset.label}
          </Button>
        ))}
      </div>

      {loading && !snapshot ? (
        <div className="overflow-hidden rounded-xl border border-border/50 bg-card/50">
          <AdminTableSkeleton rows={7} label="جاري تحميل تقرير الشركاء…" />
        </div>
      ) : (
        <div className="w-full min-w-0 xl:rounded-xl xl:border xl:border-border/50 xl:bg-card/50">
          <div className="w-full min-w-0 xl:overflow-x-auto">
            {/* One form DOM: the table reflows into labeled employee cards on smaller screens. */}
            <table role="table" className="block w-full min-w-0 text-sm xl:table xl:min-w-[1100px]">
              <thead role="rowgroup" className="max-xl:sr-only">
                <tr role="row" className="border-b border-border text-muted-foreground">
                  <th role="columnheader" scope="col" className="text-right p-3 font-medium">الموظف</th>
                  <th role="columnheader" scope="col" className="text-right p-3 font-medium">دخل للمحل</th>
                  <th role="columnheader" scope="col" className="text-right p-3 font-medium">استلم راتب (راتب + تارجت)</th>
                  <th role="columnheader" scope="col" className="text-right p-3 font-medium">سلف</th>
                  <th role="columnheader" scope="col" className="text-right p-3 font-medium">ملاحظة داخلية</th>
                  <th role="columnheader" scope="col" className="text-center p-3 font-medium w-16">إعادة</th>
                </tr>
              </thead>
              <tbody role="rowgroup" className="grid min-w-0 gap-3 xl:table-row-group">
                {rows.length === 0 ? (
                  <tr role="row" className="block xl:table-row">
                    <td role="cell" colSpan={6} className="block rounded-xl border border-border/50 bg-card/50 p-5 text-center text-muted-foreground xl:table-cell xl:rounded-none xl:border-0 xl:bg-transparent xl:p-10">
                      لا يوجد موظفون في هذا الشهر — أضف موظفاً للبدء
                    </td>
                  </tr>
                ) : (
                  rows.map((row) => {
                    const shopOver = fieldIsActive(row.shopRevenue);
                    const salaryOver = fieldIsActive(row.salaryAndTarget);
                    const advanceOver = fieldIsActive(row.advanceExcess);
                    const isOver = shopOver || salaryOver || advanceOver || row.note.trim() !== '';
                    return (
                      <tr
                        key={row.employeeId}
                        role="row"
                        className={`grid min-w-0 grid-cols-1 rounded-xl border border-border/60 sm:grid-cols-2 xl:table-row xl:rounded-none xl:border-0 xl:border-b ${isOver ? 'bg-warning-soft' : 'bg-card/50 xl:bg-transparent'}`}
                      >
                        <td role="cell" className="block min-w-0 border-b border-border/60 p-3 text-foreground font-semibold align-top sm:col-span-2 xl:table-cell xl:border-0">
                          <div className="flex min-w-0 items-center justify-between gap-2 xl:justify-start">
                            <span className="min-w-0 break-words">{row.employeeName}</span>
                            {isOver && (
                              <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-warning-soft text-warning">
                                معدّل
                              </span>
                            )}
                          </div>
                        </td>
                        <FieldAdjustCell
                          label="دخل للمحل"
                          disabled={loading || saving}
                          state={row.shopRevenue}
                          live={row.live.shopRevenue}
                          onChange={(patch) => updateField(row.employeeId, 'shopRevenue', patch)}
                        />
                        <FieldAdjustCell
                          label="استلم راتب (راتب + تارجت)"
                          disabled={loading || saving}
                          state={row.salaryAndTarget}
                          live={row.live.salaryAndTarget}
                          hint={`راتب ${formatPartnersCurrency(row.live.ledgerSalary)} + تارجت ${formatPartnersCurrency(row.live.ledgerTarget)}`}
                          onChange={(patch) => updateField(row.employeeId, 'salaryAndTarget', patch)}
                        />
                        <FieldAdjustCell
                          label="سلف"
                          disabled={loading || saving}
                          state={row.advanceExcess}
                          live={row.live.advanceExcess}
                          onChange={(patch) => updateField(row.employeeId, 'advanceExcess', patch)}
                        />
                        <td role="cell" className="block min-w-0 space-y-2 p-3 align-top xl:table-cell">
                          <p className="text-xs font-medium text-foreground xl:hidden">ملاحظة داخلية</p>
                          <Input
                            aria-label="ملاحظة داخلية"
                            disabled={loading || saving}
                            value={row.note}
                            onChange={(e) => updateRow(row.employeeId, { note: e.target.value })}
                            placeholder="اختياري — لا تظهر للشركاء"
                            className="bg-muted border-border text-foreground h-11 xl:h-9"
                          />
                        </td>
                        <td role="cell" className="block min-w-0 border-t border-border/60 p-3 text-center align-top sm:col-span-2 xl:table-cell xl:border-0">
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => resetRow(row.employeeId)}
                            disabled={!isOver || loading || saving}
                            className="w-full text-muted-foreground hover:text-warning hover:bg-warning/20 xl:w-9 xl:px-0"
                            title="إعادة لأرقام النظام"
                            aria-label="إعادة لأرقام النظام"
                          >
                            <RotateCcw className="w-4 h-4" aria-hidden="true" />
                            <span className="xl:sr-only">إعادة لأرقام النظام</span>
                          </Button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-col items-stretch gap-3 rounded-xl border border-border/50 bg-card/30 p-3 sm:flex-row sm:items-end sm:p-4">
        <div className="flex flex-1 min-w-0 flex-col gap-1.5">
          <label className="text-xs text-muted-foreground">إضافة موظف غير ظاهر في الشهر</label>
          <Select dir="rtl" value={addEmpId} onValueChange={setAddEmpId} disabled={loading || saving}>
            <SelectTrigger aria-label="إضافة موظف غير ظاهر في الشهر" className="bg-muted border-border text-foreground">
              <SelectValue placeholder="اختر موظفاً" />
            </SelectTrigger>
            <SelectContent className="bg-card border-border max-h-64">
              {availableEmployees.map((emp) => (
                <SelectItem key={emp.employeeId} value={String(emp.employeeId)} className="text-foreground">
                  {emp.employeeName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={addSelectedEmployee}
          disabled={!addEmpId || loading || saving}
          className="border-border text-foreground"
        >
          <Plus className="w-4 h-4 ml-1" />
          إضافة
        </Button>
      </div>
    </div>
  );
}

function FieldAdjustCell({
  label,
  disabled,
  state,
  live,
  hint,
  onChange,
}: {
  label: string;
  disabled: boolean;
  state: FieldFormState;
  live: number | null;
  hint?: string;
  onChange: (patch: Partial<FieldFormState>) => void;
}) {
  const active = fieldIsActive(state);
  const preview = applyFieldAdjust(live, formToAdjust(state)).value;
  const formula = describeFieldAdjust(live, formToAdjust(state));

  return (
    <td role="cell" className="block min-w-0 p-3 align-top xl:table-cell xl:min-w-[220px]">
      <div className="min-w-0 space-y-2">
        <p className="text-xs font-medium text-foreground xl:hidden">{label}</p>
        <Select
          dir="rtl"
          disabled={disabled}
          value={state.mode}
          onValueChange={(v) => onChange({ mode: v as PartnersFieldAdjustMode })}
        >
          <SelectTrigger
            aria-label={label}
            className={`min-h-11 h-auto text-sm bg-muted border-border text-foreground max-xl:[&>span]:line-clamp-none max-xl:[&>span]:text-start xl:min-h-0 xl:h-9 xl:text-xs ${
              active ? 'border-warning/40' : ''
            }`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-card border-border">
            {MODE_OPTIONS.map((mode) => (
              <SelectItem key={mode} value={mode} className="text-foreground text-xs">
                {PARTNERS_FIELD_ADJUST_MODE_LABELS[mode]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {state.mode !== 'live' && (
          <Input
            type="number" inputMode="decimal" dir="ltr"
            aria-label={`قيمة ${label}`}
            disabled={disabled}
            step="0.01"
            min="0"
            value={state.value}
            onChange={(e) => onChange({ value: e.target.value })}
            placeholder={valuePlaceholder(state.mode)}
            className={`h-11 text-right text-foreground xl:h-9 ${
              active
                ? 'bg-warning-soft border-warning/40'
                : 'bg-muted border-border'
            }`}
          />
        )}

        <p className="break-words text-xs text-muted-foreground leading-relaxed">
          من النظام: {live == null ? '—' : formatPartnersCurrency(live)}
          {hint ? ` · ${hint}` : ''}
        </p>
        {active && state.value.trim() !== '' && (
          <p className="break-words text-xs text-warning leading-relaxed">
            النتيجة: {formatPartnersCurrency(preview)}
            {formula ? ` · ${formula}` : ''}
          </p>
        )}
      </div>
    </td>
  );
}

export default function PartnersOverridesPage() {
  return (
    <Suspense fallback={
      <div className="p-6 text-muted-foreground" dir="rtl">جاري التحميل...</div>
    }>
      <PartnersOverridesPageContent />
    </Suspense>
  );
}
