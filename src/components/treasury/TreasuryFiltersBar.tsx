'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { Calendar, Clock, RefreshCw } from 'lucide-react';
import type { DayOption, ShiftOption, UserOption } from '@/lib/types/treasury';

export type TreasuryFilterSelection = {
  newDay: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  shiftMoveId: number | null;
  userId: number | null;
};

interface TreasuryFiltersBarProps {
  value: TreasuryFilterSelection;
  onFilterChange: (filters: TreasuryFilterSelection) => void;
  currentDay: { id: number; newDay: string; dayDate: string } | null;
  currentShift: { shiftMoveId: number; shiftName: string } | null;
}

async function getOptions(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('تعذر تحميل الاختيارات');
  return response.json();
}

const fieldClass = 'min-h-11 w-full min-w-0 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
const actionClass = 'flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-surface-muted px-3 py-2 text-sm font-medium text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

export default function TreasuryFiltersBar({ value, onFilterChange, currentDay, currentShift }: TreasuryFiltersBarProps) {
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  const [days, setDays] = useState<DayOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [optionStatus, setOptionStatus] = useState<{ attempt: number; daysError: boolean; usersError: boolean } | null>(null);
  const optionsPending = optionStatus?.attempt !== attempt;
  const shiftScope = useMemo(() => ({ day: value.newDay, attempt }), [value.newDay, attempt]);
  const [shiftResult, setShiftResult] = useState<{ scope: typeof shiftScope; items: ShiftOption[]; error: boolean } | null>(null);
  const currentShifts = shiftResult?.scope === shiftScope ? shiftResult : null;
  const shifts = currentShifts?.items ?? [];
  const loadingShifts = !!value.newDay && !currentShifts;
  const optionsError = (!optionsPending && (optionStatus?.daysError || optionStatus?.usersError)) || currentShifts?.error;

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const [dayResult, userResult] = await Promise.allSettled([
        getOptions('/api/business-days?limit=30', controller.signal),
        getOptions('/api/users?active=true', controller.signal),
      ]);
      if (controller.signal.aborted) return;
      const dayRows = dayResult.status === 'fulfilled' ? dayResult.value?.days : null;
      const userRows = userResult.status === 'fulfilled' ? (Array.isArray(userResult.value) ? userResult.value : userResult.value?.users) : null;
      setDays(Array.isArray(dayRows) ? dayRows.map(d => ({
        newDay: d.newDay, dayDate: d.dayDate, label: `يوم ${d.newDay}`, isOpen: d.isOpen,
      })) : []);
      setUsers(Array.isArray(userRows) ? userRows.map(u => ({ userId: u.UserID, userName: u.UserName })) : []);
      setOptionStatus({ attempt, daysError: !Array.isArray(dayRows), usersError: !Array.isArray(userRows) });
    };
    void load();
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!shiftScope.day) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const data = await getOptions(`/api/shifts?newDay=${encodeURIComponent(shiftScope.day!)}`, controller.signal);
        if (!Array.isArray(data?.shifts)) throw new Error('Invalid shifts');
        const items = data.shifts.map((s: { ShiftMoveID: number; ShiftName: string; UserName: string }) => ({
          shiftMoveId: s.ShiftMoveID, shiftName: s.ShiftName, userName: s.UserName, label: `${s.ShiftName} - ${s.UserName}`,
        }));
        if (!controller.signal.aborted) setShiftResult({ scope: shiftScope, items, error: false });
      } catch {
        if (!controller.signal.aborted) setShiftResult({ scope: shiftScope, items: [], error: true });
      }
    };
    void load();
    return () => controller.abort();
  }, [shiftScope]);

  const selectDay = (day: string | null) => onFilterChange({ ...value, newDay: day, dateFrom: null, dateTo: null, shiftMoveId: null });
  const selectDate = (field: 'dateFrom' | 'dateTo', date: string) =>
    onFilterChange({ ...value, newDay: null, shiftMoveId: null, [field]: date || null });
  const selectCurrent = (includeShift: boolean) => {
    if (!currentDay) return;
    onFilterChange({
      newDay: currentDay.newDay, dateFrom: null, dateTo: null, userId: null,
      shiftMoveId: includeShift ? currentShift?.shiftMoveId ?? null : null,
    });
  };
  const invalidRange = !!(value.dateFrom && value.dateTo && value.dateFrom > value.dateTo);
  const rangeActive = !!(value.dateFrom || value.dateTo);

  return (
    <section aria-label="فلاتر الخزنة" className="rounded-xl border border-border bg-card p-3 shadow-xs sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar className="size-5 shrink-0 text-primary" aria-hidden="true" />
          <h3 className="text-lg font-bold text-foreground">فلاتر الخزنة</h3>
        </div>
        <span className="text-xs text-muted-foreground">{value.newDay ? 'يوم عمل محدد' : rangeActive ? 'فترة بالتاريخ' : 'لم يتم اختيار فترة'}</span>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <button type="button" onClick={() => selectCurrent(false)} disabled={!currentDay} className={actionClass}><Calendar className="size-4" aria-hidden="true" /> اليوم الحالي</button>
        <button type="button" onClick={() => selectCurrent(true)} disabled={!currentDay || !currentShift} className={actionClass}><Clock className="size-4" aria-hidden="true" /> الوردية الحالية</button>
        <button type="button" onClick={() => onFilterChange({ newDay: null, dateFrom: null, dateTo: null, shiftMoveId: null, userId: null })} className={actionClass}><RefreshCw className="size-4" aria-hidden="true" /> مسح الفلاتر</button>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">اختر يوم عمل أو نطاقًا زمنيًا. اختيار نطاق بالتاريخ يلغي اختيار اليوم والوردية.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <div className="min-w-0">
          <label htmlFor={id + '-day'} className="mb-1 block text-xs font-medium text-muted-foreground">اليوم</label>
          <select id={id + '-day'} value={value.newDay ?? ''} onChange={e => selectDay(e.target.value || null)} disabled={optionsPending} className={fieldClass}>
            <option value="">اختر اليوم</option>
            {value.newDay && !days.some(d => d.newDay === value.newDay) && <option value={value.newDay}>يوم {value.newDay}</option>}
            {days.map(day => <option key={day.newDay} value={day.newDay}>{day.label}{day.isOpen ? ' (مفتوح)' : ''}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor={id + '-from'} className="mb-1 block text-xs font-medium text-muted-foreground">من تاريخ</label>
          <input id={id + '-from'} type="date" value={value.dateFrom ?? ''} onChange={e => selectDate('dateFrom', e.target.value)} aria-invalid={invalidRange || undefined} className={fieldClass} />
        </div>
        <div className="min-w-0">
          <label htmlFor={id + '-to'} className="mb-1 block text-xs font-medium text-muted-foreground">إلى تاريخ</label>
          <input id={id + '-to'} type="date" value={value.dateTo ?? ''} onChange={e => selectDate('dateTo', e.target.value)} aria-invalid={invalidRange || undefined} className={fieldClass} />
        </div>
        <div className="min-w-0">
          <label htmlFor={id + '-shift'} className="mb-1 block text-xs font-medium text-muted-foreground">الوردية</label>
          <select id={id + '-shift'} value={value.shiftMoveId ?? ''} onChange={e => onFilterChange({ ...value, shiftMoveId: e.target.value ? Number(e.target.value) : null })} disabled={!value.newDay || loadingShifts} className={fieldClass}>
            <option value="">كل الورديات</option>
            {value.shiftMoveId != null && !shifts.some(s => s.shiftMoveId === value.shiftMoveId) && <option value={value.shiftMoveId}>{currentShift?.shiftMoveId === value.shiftMoveId ? currentShift.shiftName : `وردية ${value.shiftMoveId}`}</option>}
            {shifts.map(shift => <option key={shift.shiftMoveId} value={shift.shiftMoveId}>{shift.label}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor={id + '-user'} className="mb-1 block text-xs font-medium text-muted-foreground">المستخدم</label>
          <select id={id + '-user'} value={value.userId ?? ''} onChange={e => onFilterChange({ ...value, userId: e.target.value ? Number(e.target.value) : null })} disabled={optionsPending} className={fieldClass}>
            <option value="">كل المستخدمين</option>
            {value.userId != null && !users.some(u => u.userId === value.userId) && <option value={value.userId}>مستخدم {value.userId}</option>}
            {users.map(user => <option key={user.userId} value={user.userId}>{user.userName}</option>)}
          </select>
        </div>
      </div>
      {(optionsPending || loadingShifts) && <p role="status" className="mt-3 text-xs text-muted-foreground">جاري تحميل اختيارات الفلاتر...</p>}
      {optionsError && <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-destructive"><span>تعذر تحميل بعض اختيارات الفلاتر.</span><button type="button" onClick={() => setAttempt(v => v + 1)} className={actionClass}>إعادة تحميل الاختيارات</button></div>}
    </section>
  );
}
