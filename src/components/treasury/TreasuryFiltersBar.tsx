'use client';

import { useState, useEffect, useRef } from 'react';
import { Calendar, CalendarRange, Clock, RefreshCw, ChevronDown, SlidersHorizontal } from 'lucide-react';
import type { ShiftOption, UserOption } from '@/lib/types/treasury';

interface TreasuryFiltersBarProps {
  initialBusinessDay?: string | null;
  onFilterChange: (filters: {
    newDay: string | null;
    dateFrom: string | null;
    dateTo: string | null;
    shiftMoveId: number | null;
    userId: number | null;
  }) => void;
  currentDay: { id: number; newDay: string; dayDate: string } | null;
  currentShift: { shiftMoveId: number; shiftName: string } | null;
}

type PeriodMode = 'today' | 'month' | 'custom';

function cairoToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
}

export default function TreasuryFiltersBar({
  initialBusinessDay,
  onFilterChange,
  currentDay,
  currentShift,
}: TreasuryFiltersBarProps) {
  const [mode, setMode] = useState<PeriodMode>(initialBusinessDay ? 'custom' : 'today');
  const [specificDay, setSpecificDay] = useState<string>(initialBusinessDay ?? '');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [selectedShiftMoveId, setSelectedShiftMoveId] = useState<number | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);

  const [shifts, setShifts] = useState<ShiftOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [loadingShifts, setLoadingShifts] = useState(false);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const advancedActiveCount = [specificDay, dateFrom, dateTo, selectedShiftMoveId, selectedUserId].filter(Boolean).length;

  const businessToday = currentDay?.dayDate || currentDay?.newDay || cairoToday();
  const monthStart = `${businessToday.slice(0, 7)}-01`;

  // Keep latest callback without re-emitting on parent re-renders.
  const emitRef = useRef(onFilterChange);
  emitRef.current = onFilterChange;

  useEffect(() => {
    loadUsers();
  }, []);

  // Shifts belong to a single business day: today, or the picked day.
  const shiftDay = mode === 'today' ? businessToday : mode === 'custom' && specificDay ? specificDay : null;
  useEffect(() => {
    if (shiftDay) {
      loadShifts(shiftDay);
    } else {
      setShifts([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shiftDay]);

  // Emit filter changes. Default view is the current business day.
  useEffect(() => {
    if (mode === 'today') {
      emitRef.current({
        newDay: currentDay?.newDay ?? null,
        dateFrom: null,
        dateTo: null,
        shiftMoveId: selectedShiftMoveId,
        userId: selectedUserId,
      });
    } else if (mode === 'month') {
      emitRef.current({
        newDay: null,
        dateFrom: monthStart,
        dateTo: businessToday,
        shiftMoveId: null,
        userId: selectedUserId,
      });
    } else {
      emitRef.current({
        newDay: specificDay || null,
        dateFrom: specificDay ? null : dateFrom || null,
        dateTo: specificDay ? null : dateTo || null,
        shiftMoveId: selectedShiftMoveId,
        userId: selectedUserId,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, currentDay?.newDay, businessToday, monthStart, specificDay, dateFrom, dateTo, selectedShiftMoveId, selectedUserId]);

  const loadShifts = async (newDay: string) => {
    setLoadingShifts(true);
    try {
      const response = await fetch(`/api/shifts?newDay=${encodeURIComponent(newDay)}`);
      if (response.ok) {
        const data = await response.json();
        setShifts(
          data.shifts.map((s: any) => ({
            shiftMoveId: s.ShiftMoveID,
            shiftName: s.ShiftName,
            userName: s.UserName,
            label: `${s.ShiftName} - ${s.UserName}`,
          })),
        );
      }
    } catch (error) {
      console.error('Failed to load shifts:', error);
    } finally {
      setLoadingShifts(false);
    }
  };

  const loadUsers = async () => {
    setLoadingUsers(true);
    try {
      const response = await fetch('/api/users?active=true');
      if (response.ok) {
        const data = await response.json();
        const rawUsers = Array.isArray(data) ? data : data.users || [];
        setUsers(rawUsers.map((u: any) => ({ userId: u.UserID, userName: u.UserName })));
      }
    } catch (error) {
      console.error('Failed to load users:', error);
    } finally {
      setLoadingUsers(false);
    }
  };

  const pickToday = () => {
    setMode('today');
    setSpecificDay('');
    setDateFrom('');
    setDateTo('');
  };

  const pickMonth = () => {
    setMode('month');
    setSpecificDay('');
    setDateFrom('');
    setDateTo('');
    setSelectedShiftMoveId(null);
  };

  const handleReset = () => {
    pickToday();
    setSelectedShiftMoveId(null);
    setSelectedUserId(null);
  };

  const inputClass =
    'w-full min-h-11 bg-muted border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-ring focus-visible:ring-2 focus-visible:ring-ring transition-colors disabled:opacity-50';
  const labelClass = 'block text-xs text-muted-foreground font-medium mb-2';
  const advancedClass = `${showAdvanced ? '' : 'hidden'} lg:block`;

  return (
    <div className="bg-card border border-border rounded-xl p-3 sm:p-5 shadow-xs">
      <div className="flex items-center gap-3 mb-4">
        <div className="p-2 bg-warning-soft rounded-xl">
          <Calendar className="h-5 w-5 text-warning" />
        </div>
        <h3 className="text-lg font-bold text-foreground">فلاتر الخزنة</h3>
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          aria-expanded={showAdvanced}
          className="ms-auto flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-muted px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground lg:hidden"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
          فلاتر إضافية
          {advancedActiveCount > 0 && (
            <span className="rounded-full bg-primary/15 px-1.5 text-[10px] font-bold text-primary">{advancedActiveCount}</span>
          )}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </div>

      {/* Period: today (default) or month-to-date */}
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="فترة العرض">
        <button
          type="button"
          onClick={pickToday}
          aria-pressed={mode === 'today'}
          className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-bold transition-colors ${
            mode === 'today'
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-muted text-muted-foreground hover:text-foreground'
          }`}
        >
          <Calendar className="h-4 w-4" aria-hidden />
          اليوم الحالي
        </button>
        <button
          type="button"
          onClick={pickMonth}
          aria-pressed={mode === 'month'}
          className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-bold transition-colors ${
            mode === 'month'
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-muted text-muted-foreground hover:text-foreground'
          }`}
        >
          <CalendarRange className="h-4 w-4" aria-hidden />
          من أول الشهر
        </button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground" dir="rtl">
        {mode === 'month'
          ? <>عرض الحركات من <span dir="ltr" className="font-medium text-foreground">{monthStart}</span> إلى <span dir="ltr" className="font-medium text-foreground">{businessToday}</span></>
          : mode === 'custom' && specificDay
            ? <>عرض يوم <span dir="ltr" className="font-medium text-foreground">{specificDay}</span></>
            : mode === 'custom' && dateFrom && dateTo
              ? <>عرض الحركات من <span dir="ltr" className="font-medium text-foreground">{dateFrom}</span> إلى <span dir="ltr" className="font-medium text-foreground">{dateTo}</span></>
              : mode === 'custom' && dateFrom
                ? <>عرض الحركات من <span dir="ltr" className="font-medium text-foreground">{dateFrom}</span></>
                : mode === 'custom' && dateTo
                  ? <>عرض الحركات حتى <span dir="ltr" className="font-medium text-foreground">{dateTo}</span></>
                  : <>عرض اليوم الحالي <span dir="ltr" className="font-medium text-foreground">{businessToday}</span></>}
      </p>

      <div className="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Specific past day */}
        <div className={advancedClass}>
          <label className={labelClass} htmlFor="treasury-specific-day">يوم محدد</label>
          <input
            id="treasury-specific-day"
            type="date"
            value={specificDay}
            max={businessToday}
            onChange={(e) => {
              setSpecificDay(e.target.value);
              if (e.target.value) {
                setMode('custom');
                setDateFrom('');
                setDateTo('');
              } else {
                setMode('today');
              }
            }}
            className={inputClass}
          />
        </div>

        {/* Custom range */}
        <div className={advancedClass}>
          <label className={labelClass} htmlFor="treasury-date-from">من تاريخ</label>
          <input
            id="treasury-date-from"
            type="date"
            value={dateFrom}
            max={dateTo || businessToday}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setSpecificDay('');
              setMode(e.target.value || dateTo ? 'custom' : 'today');
            }}
            className={inputClass}
          />
        </div>
        <div className={advancedClass}>
          <label className={labelClass} htmlFor="treasury-date-to">إلى تاريخ</label>
          <input
            id="treasury-date-to"
            type="date"
            value={dateTo}
            min={dateFrom || undefined}
            max={businessToday}
            onChange={(e) => {
              setDateTo(e.target.value);
              setSpecificDay('');
              setMode(e.target.value || dateFrom ? 'custom' : 'today');
            }}
            className={inputClass}
          />
        </div>

        {/* Shift */}
        <div className={advancedClass}>
          <label className={labelClass} htmlFor="treasury-shift">الوردية</label>
          <select
            id="treasury-shift"
            value={selectedShiftMoveId || ''}
            onChange={(e) => setSelectedShiftMoveId(e.target.value ? parseInt(e.target.value) : null)}
            disabled={loadingShifts || !shiftDay}
            className={inputClass}
          >
            <option value="">كل الورديات</option>
            {shifts.map((shift) => (
              <option key={shift.shiftMoveId} value={shift.shiftMoveId}>
                {shift.label}
              </option>
            ))}
          </select>
        </div>

        {/* User */}
        <div className={advancedClass}>
          <label className={labelClass} htmlFor="treasury-user">المستخدم</label>
          <select
            id="treasury-user"
            value={selectedUserId || ''}
            onChange={(e) => setSelectedUserId(e.target.value ? parseInt(e.target.value) : null)}
            disabled={loadingUsers}
            className={inputClass}
          >
            <option value="">كل المستخدمين</option>
            {users.map((user) => (
              <option key={user.userId} value={user.userId}>
                {user.userName}
              </option>
            ))}
          </select>
        </div>

        {/* Quick actions */}
        <div className={`${showAdvanced ? 'flex' : 'hidden'} lg:flex md:col-span-2 items-end gap-2`}>
          <button
            type="button"
            onClick={() => currentShift && setSelectedShiftMoveId(currentShift.shiftMoveId)}
            disabled={!currentShift || mode === 'month'}
            className="flex min-h-11 items-center gap-2 px-4 py-2 bg-warning-soft text-warning border border-warning/20 rounded-xl text-sm font-medium hover:bg-warning/15 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Clock className="h-4 w-4" aria-hidden />
            الوردية الحالية
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="flex min-h-11 items-center gap-2 px-4 py-2 bg-muted text-muted-foreground border border-border rounded-xl text-sm font-medium hover:text-foreground transition-colors"
          >
            <RefreshCw className="h-4 w-4" aria-hidden />
            إعادة تعيين
          </button>
        </div>
      </div>
    </div>
  );
}
