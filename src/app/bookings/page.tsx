'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Plus, Search, RefreshCw, CalendarDays,
  Phone, User, Clock, AlertCircle,
  Loader2, Trash2, X, CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import CreateBookingModal from '@/components/bookings/CreateBookingModal';
import { useSession } from '@/hooks/useSession';
import { FETCH_TIMEOUT_MS, fetchWithTimeout, isTimeoutError } from '@/lib/fetchWithTimeout';

type BookingStatus =
  | 'pending' | 'confirmed' | 'arrived' | 'queued'
  | 'in_service' | 'completed' | 'cancelled' | 'no_show' | 'rescheduled';

interface Booking {
  BookingID:      number;
  BookingCode:    string | null;
  ClientID:       number | null;
  AssignedEmpID:  number | null;
  BookingDate:    string;
  StartTime:      string;
  EndTime:        string | null;
  Status:         BookingStatus;
  Source:         string;
  Notes:          string | null;
  QueueTicketID:  number | null;
  ConvertedInvID: number | null;
  ClientName:     string | null;
  ClientMobile:   string | null;
  EmpName:        string | null;
  ServiceCount:   number;
  ServiceNames:   string | null;
  TotalPrice:     number | null;
  TotalDuration:  number | null;
}

// ─── Status config ────────────────────────────────────────────────────────────
const STATUS_CONFIG: Record<BookingStatus, { label: string; color: string; bg: string }> = {
  pending: { label: 'معلق', color: 'var(--muted-foreground)', bg: 'var(--muted)' },
  confirmed: { label: 'مؤكد', color: 'var(--info)', bg: 'var(--info-soft)' },
  arrived: { label: 'وصل', color: 'var(--success)', bg: 'var(--success-soft)' },
  queued: { label: 'وصل', color: 'var(--success)', bg: 'var(--success-soft)' },
  in_service: { label: 'قيد الخدمة', color: 'var(--brand)', bg: 'var(--brand-soft)' },
  completed: { label: 'مكتمل', color: 'var(--success)', bg: 'var(--success-soft)' },
  cancelled: { label: 'ملغي', color: 'var(--muted-foreground)', bg: 'var(--muted)' },
  no_show: { label: 'لم يحضر', color: 'var(--destructive)', bg: 'var(--destructive-soft)' },
  rescheduled: { label: 'أُعيد جدولة', color: 'var(--brand)', bg: 'var(--brand-soft)' },
};

// ─── Day label helpers ────────────────────────────────────────────────────────
function getDayLabel(dateStr: string): string {
  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const tomorrowStr = tomorrow.toISOString().slice(0, 10);

  if (dateStr === todayStr)     return 'اليوم';
  if (dateStr === tomorrowStr)  return 'غدًا';

  const d = new Date(dateStr + 'T00:00:00');
  return d.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
}

function formatTime(value: unknown): string {
  if (!value) return '—';
  const s = String(value);
  // Handle ISO string from SQL time column (1970-01-01T...)
  if (s.includes('T')) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      return `${String(d.getUTCHours()).padStart(2,'0')}:${String(d.getUTCMinutes()).padStart(2,'0')}`;
    }
  }
  return s.slice(0, 5);
}

// ─── Toast ────────────────────────────────────────────────────────────────────
interface Toast { id: number; type: 'success' | 'error'; message: string }

// ─── Helper: Check if booking is cancelled ─────────────────────────────────────
function isCancelledBooking(status: string): boolean {
  return status === 'cancelled' || status === 'canceled' || status === 'cancel' || status === 'ملغي';
}

// ─── Confirm dialog for cancel ────────────────────────────────────────────────
function ConfirmDialog({
  bookingId, onConfirm, onCancel, loading,
}: { bookingId: number; onConfirm: () => void; onCancel: () => void; loading: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" dir="rtl">
      <div className="bg-card border border-border rounded-2xl p-6 w-[min(20rem,calc(100vw-2rem))] shadow-lg">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-destructive-soft flex items-center justify-center">
            <Trash2 size={18} className="text-destructive" />
          </div>
          <div>
            <p className="text-foreground font-semibold text-sm">إلغاء الحجز</p>
            <p className="text-muted-foreground text-xs">حجز رقم #{bookingId}</p>
          </div>
        </div>
        <p className="text-foreground text-sm mb-5">هل أنت متأكد من حذف / إلغاء هذا الحجز؟</p>
        <div className="flex gap-2">
          <button
            onClick={onConfirm}
            disabled={loading}
            className="flex-1 flex items-center justify-center gap-2 py-2 rounded-xl bg-destructive hover:bg-destructive/90 text-destructive-foreground text-sm font-semibold transition-colors disabled:opacity-60"
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
            تأكيد الإلغاء
          </button>
          <button
            onClick={onCancel}
            disabled={loading}
            className="flex-1 py-2 rounded-xl border border-border text-foreground text-sm hover:bg-muted transition-colors disabled:opacity-60"
          >
            رجوع
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Confirm dialog for restore ─────────────────────────────────────────────────
function RestoreConfirmDialog({
  bookingId, onConfirm, onCancel, loading,
}: { bookingId: number; onConfirm: () => void; onCancel: () => void; loading: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" dir="rtl">
      <div className="bg-card border border-warning/30 rounded-2xl p-6 w-[min(20rem,calc(100vw-2rem))] shadow-lg">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-full bg-warning-soft flex items-center justify-center">
            <RotateCcw size={18} className="text-warning" />
          </div>
          <div>
            <p className="text-foreground font-semibold text-sm">إرجاع الحجز؟</p>
            <p className="text-muted-foreground text-xs">حجز رقم #{bookingId}</p>
          </div>
        </div>
        <p className="text-foreground text-sm mb-5">سيتم إعادة تفعيل هذا الحجز وإرجاعه إلى الحجوزات المؤكدة.</p>
        <div className="flex gap-2">
          <button
            onClick={onConfirm}
            disabled={loading}
            className="flex-1 flex items-center justify-center gap-2 py-2 rounded-xl bg-warning hover:bg-warning/90 text-warning-foreground text-sm font-semibold transition-colors disabled:opacity-60"
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            تأكيد الإرجاع
          </button>
          <button
            onClick={onCancel}
            disabled={loading}
            className="flex-1 py-2 rounded-xl border border-border text-foreground text-sm hover:bg-muted transition-colors disabled:opacity-60"
          >
            إلغاء
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Skeleton row ─────────────────────────────────────────────────────────────
function SkeletonGroup() {
  return (
    <div className="mb-6">
      <div className="h-5 w-40 bg-muted rounded-lg mb-3 animate-pulse" />
      {[1, 2].map(i => (
        <div key={i} className="border border-border rounded-xl p-4 mb-2 animate-pulse">
          <div className="flex gap-3">
            <div className="w-10 h-10 rounded-full bg-muted" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-1/3 bg-muted rounded" />
              <div className="h-3 w-1/2 bg-muted rounded" />
            </div>
            <div className="h-6 w-14 bg-muted rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Booking card ─────────────────────────────────────────────────────────────
function BookingCard({
  booking, onCancelClick, onRestoreClick, cancelLoading, restoreLoading,
}: {
  booking: Booking;
  onCancelClick: (b: Booking) => void;
  onRestoreClick: (b: Booking) => void;
  cancelLoading: boolean;
  restoreLoading: boolean;
}) {
  const cfg = STATUS_CONFIG[booking.Status] ?? STATUS_CONFIG.pending;
  const isClosed = ['cancelled','completed','no_show'].includes(booking.Status);
  const isCancelled = isCancelledBooking(booking.Status);

  return (
    <div
      className="border border-border rounded-xl p-4 hover:border-border transition-colors"
      style={{ background: 'var(--card)' }}
    >
      <div className="flex items-start gap-3">
        {/* Time column */}
        <div className="shrink-0 text-center w-12">
          <p className="text-foreground font-bold text-base leading-tight">{formatTime(booking.StartTime)}</p>
          {booking.EndTime && (
            <p className="text-muted-foreground text-[10px] mt-0.5">{formatTime(booking.EndTime)}</p>
          )}
        </div>

        {/* Separator */}
        <div className="shrink-0 mt-1 flex flex-col items-center" aria-hidden>
          <div className="w-px flex-1 bg-muted min-h-[28px]" />
        </div>

        {/* Main content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <p className="text-foreground font-semibold text-sm leading-tight">
                {booking.ClientName || <span className="text-muted-foreground">عميل غير محدد</span>}
              </p>
              {booking.ClientMobile && (
                <p className="text-muted-foreground text-xs flex items-center gap-1 mt-0.5">
                  <Phone size={9} />{booking.ClientMobile}
                </p>
              )}
            </div>
            <span
              className="text-xs px-2.5 py-0.5 rounded-full font-medium shrink-0"
              style={{ color: cfg.color, background: cfg.bg, border: `1px solid color-mix(in srgb, ${cfg.color} 25%, transparent)` }}
            >
              {cfg.label}
            </span>
          </div>

          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
            {booking.EmpName && (
              <span className="flex items-center gap-1">
                <User size={10} className="text-muted-foreground" />مع {booking.EmpName}
              </span>
            )}
            {booking.ServiceNames ? (
              <span className="flex items-center gap-1 truncate max-w-[200px]">
                <Clock size={10} className="text-muted-foreground shrink-0" />{booking.ServiceNames}
              </span>
            ) : booking.ServiceCount > 0 ? (
              <span className="flex items-center gap-1">
                <Clock size={10} className="text-muted-foreground" />{booking.ServiceCount} خدمة
              </span>
            ) : null}
            {booking.TotalPrice != null && booking.TotalPrice > 0 && (
              <span className="text-warning">{booking.TotalPrice} ج.م</span>
            )}
            {booking.BookingCode && (
              <span className="hidden text-muted-foreground font-mono sm:inline">{booking.BookingCode}</span>
            )}
          </div>
        </div>

        {/* Action buttons */}
        {/* Declutter (Worker E): removed the permanently-disabled «تعديل»
            pencil (no capability behind it — edit lives in the booking
            detail/operations flows); only real actions remain. */}
        <div className="flex items-center gap-1 shrink-0">

          {/* Restore button - only for cancelled bookings */}
          {isCancelled && (
            <button
              type="button"
              onClick={() => onRestoreClick(booking)}
              disabled={restoreLoading}
              title="إرجاع الحجز إلى الحجوزات المؤكدة"
              className="grid min-h-11 min-w-11 place-items-center rounded-lg text-warning hover:text-warning hover:bg-warning-soft border border-warning/30 transition-colors disabled:opacity-40"
            >
              {restoreLoading ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />}
            </button>
          )}
          
          {/* Cancel button - not shown for closed bookings (unless cancelled which has restore instead) */}
          {!isClosed && (
            <button
              type="button"
              onClick={() => onCancelClick(booking)}
              disabled={cancelLoading}
              title="إلغاء الحجز"
              className="grid min-h-11 min-w-11 place-items-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-destructive-soft transition-colors disabled:opacity-40"
            >
              {cancelLoading ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function BookingsPage() {
  // The booking modal reads the public booking endpoints, which require the branch code.
  const { user } = useSession();
  const activeBranchCode = user?.ActiveBranchCode ?? null;
  const [bookings, setBookings]       = useState<Booking[]>([]);
  const [loading, setLoading]         = useState(true);
  const [hasLoaded, setHasLoaded]     = useState(false);
  const [error, setError]             = useState<string | null>(null);
  const [search, setSearch]           = useState('');
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [toasts, setToasts]     = useState<Toast[]>([]);
  const [confirmTarget, setConfirmTarget] = useState<Booking | null>(null);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<Booking | null>(null);
  const [restoreLoading, setRestoreLoading] = useState(false);
  const toastIdRef = useRef(0);
  const fetchGenRef = useRef(0);

  const addToast = useCallback((type: Toast['type'], message: string) => {
    const id = ++toastIdRef.current;
    setToasts(t => [...t, { id, type, message }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 3500);
  }, []);

  // Compute 7-day range once
  const { dateFrom, dateTo } = useMemo(() => {
    const today = new Date();
    const from = today.toISOString().slice(0, 10);
    const end = new Date(today); end.setDate(today.getDate() + 6);
    const to = end.toISOString().slice(0, 10);
    return { dateFrom: from, dateTo: to };
  }, []);

  const fetchData = useCallback(async () => {
    // Generation guard + watchdog: the header loading state must clear
    // even if the request promise never settles (stalled body, service
    // worker, deploy-window hang — PR #639) and a stale request must
    // not clear a newer request's loading state.
    const gen = ++fetchGenRef.current;
    setLoading(true);
    setError(null);
    const watchdog = setTimeout(() => {
      if (fetchGenRef.current !== gen) return;
      setLoading(false);
      setError(prev => prev ?? 'انتهت مهلة الاتصال — لم يتم تحديث الحجوزات، تحقق من الشبكة وحاول مجدداً.');
    }, FETCH_TIMEOUT_MS + 5000);
    try {
      const params = new URLSearchParams({ dateFrom, dateTo });
      const res = await fetchWithTimeout(`/api/bookings?${params}`);
      if (!res.ok) throw new Error('فشل الاتصال');
      const data = await res.json();
      if (fetchGenRef.current !== gen) return;
      setBookings(data.bookings || []);
      setHasLoaded(true);
      setError(null);
    } catch (err) {
      if (fetchGenRef.current !== gen) return;
      // Keep previous bookings on screen; only the banner reports failure.
      setError(isTimeoutError(err)
        ? 'انتهت مهلة الاتصال — لم يتم تحديث الحجوزات، تحقق من الشبكة وحاول مجدداً.'
        : 'فشل تحميل الحجوزات. تحقق من الاتصال وحاول مجدداً.');
    } finally {
      clearTimeout(watchdog);
      if (fetchGenRef.current === gen) setLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // Filter by search query
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return bookings;
    return bookings.filter(b =>
      (b.ClientName   ?? '').toLowerCase().includes(q) ||
      (b.ClientMobile ?? '').toLowerCase().includes(q) ||
      (b.BookingCode  ?? '').toLowerCase().includes(q) ||
      (b.EmpName      ?? '').toLowerCase().includes(q) ||
      (b.ServiceNames ?? '').toLowerCase().includes(q)
    );
  }, [bookings, search]);

  // Group by date
  const grouped = useMemo(() => {
    const map = new Map<string, Booking[]>();
    // Pre-populate all 7 days in order
    for (let i = 0; i < 7; i++) {
      const d = new Date(); d.setDate(d.getDate() + i);
      map.set(d.toISOString().slice(0, 10), []);
    }
    for (const b of filtered) {
      const key = String(b.BookingDate).slice(0, 10);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(b);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);

  // Soft cancel
  const handleCancel = async () => {
    if (!confirmTarget) return;
    setCancelLoading(true);
    try {
      const res = await fetchWithTimeout(`/api/bookings/${confirmTarget.BookingID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel' }),
      });
      const data = await res.json();
      if (!res.ok) {
        addToast('error', data.error || 'فشل إلغاء الحجز');
        return;
      }
      addToast('success', 'تم إلغاء الحجز بنجاح');
      setConfirmTarget(null);
      fetchData();
    } catch {
      addToast('error', 'فشل الاتصال بالخادم');
    } finally {
      setCancelLoading(false);
    }
  };

  // Restore booking
  const handleRestore = async () => {
    if (!restoreTarget) return;
    setRestoreLoading(true);
    try {
      const res = await fetchWithTimeout(`/api/bookings/${restoreTarget.BookingID}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore' }),
      });
      const data = await res.json();
      if (!res.ok) {
        addToast('error', data.error || 'فشل إرجاع الحجز');
        return;
      }
      addToast('success', 'تم إرجاع الحجز بنجاح');
      setRestoreTarget(null);
      fetchData();
    } catch {
      addToast('error', 'فشل الاتصال بالخادم');
    } finally {
      setRestoreLoading(false);
    }
  };

  const totalFiltered = filtered.length;

  return (
    <div className="h-full min-h-0 min-w-0 flex flex-col bg-background" dir="rtl">

      {/* ── Header ──────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-6 py-3 sm:py-4 border-b border-border shrink-0">
        <div>
          <h1 className="text-lg font-black text-foreground tracking-tight">إدارة الحجوزات</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            حجوزات الـ 7 أيام القادمة
            {hasLoaded
              ? ` · ${totalFiltered} حجز`
              : loading
                ? ' · جاري التحميل...'
                : error
                  ? ' · تعذر التحميل'
                  : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={fetchData}
            disabled={loading}
            aria-label="تحديث الحجوزات"
            className="flex min-h-11 min-w-11 items-center justify-center p-2 rounded-xl border border-border text-muted-foreground hover:text-foreground hover:border-border transition-all disabled:opacity-50 md:min-h-0 md:min-w-0"
            title="تحديث"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
          <button
            data-drvo-tour="booking-new" onClick={() => setCreateModalOpen(true)}
            className="flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-all md:min-h-0"
            style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
          >
            <Plus size={15} /> حجز جديد
          </button>
        </div>
      </div>

      {/* ── Search ──────────────────────────────────────────────────── */}
      <div className="px-3 sm:px-6 py-3 border-b border-border shrink-0">
        <div className="relative">
          <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search" inputMode="search" autoComplete="off"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="ابحث باسم العميل، رقم الهاتف، كود الحجز، الحلاق، الخدمة..."
            className="w-full bg-card border border-border rounded-xl pr-9 pl-4 py-2.5 text-sm text-foreground placeholder-muted-foreground focus:outline-none focus:border-ring focus-visible:ring-2 focus-visible:ring-ring transition-colors"
          />
          {search && (
            <button onClick={() => setSearch('')} aria-label="مسح البحث" className="absolute left-1 top-1/2 flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground md:min-h-0 md:min-w-0 md:left-3">
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {/* ── Body ────────────────────────────────────────────────────── */}
      <div data-scroll-restore="bookings-list" className="min-h-0 flex-1 overflow-y-auto px-3 sm:px-6 py-5 space-y-6 scrollbar-luxury-v">

        {loading && !hasLoaded ? (
          <>{[1,2,3].map(i => <SkeletonGroup key={i} />)}</>

        ) : error && !hasLoaded ? (
          <div className="flex flex-col items-center justify-center h-48 text-center gap-3">
            <AlertCircle size={32} className="text-destructive" />
            <p className="text-destructive text-sm">{error}</p>
            <button
              onClick={fetchData}
              className="px-4 py-1.5 rounded-lg border border-border text-foreground text-xs hover:bg-muted transition-colors"
            >
              إعادة المحاولة
            </button>
          </div>

        ) : totalFiltered === 0 && search ? (
          <div className="flex flex-col items-center justify-center h-48 text-center gap-3">
            <Search size={28} className="text-muted-foreground" />
            <p className="text-muted-foreground text-sm">لا توجد نتائج لـ &quot;{search}&quot;</p>
            <button onClick={() => setSearch('')} className="text-xs text-warning underline">مسح البحث</button>
          </div>

        ) : (
          <>
          {error && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-destructive-soft px-4 py-3 text-sm text-destructive">
              <span>{error}</span>
              <button onClick={fetchData} disabled={loading} className="min-h-11 rounded-lg border border-destructive/40 px-3 font-semibold disabled:opacity-50 md:min-h-0">إعادة المحاولة</button>
            </div>
          )}
          {grouped.map(([dateKey, items]) => (
            <div key={dateKey}>
              {/* Day header */}
              <div className="flex items-center gap-3 mb-3">
                <div className="flex items-center gap-2">
                  <CalendarDays size={14} className="text-warning" />
                  <span className="text-sm font-bold text-foreground">{getDayLabel(dateKey)}</span>
                  <span className="text-xs text-muted-foreground">
                    {new Date(dateKey + 'T00:00:00').toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' })}
                  </span>
                </div>
                <div className="flex-1 h-px bg-muted" />
                <span className="text-xs text-muted-foreground">{items.length} حجز</span>
              </div>

              {/* Bookings or empty */}
              {items.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground/70">لا توجد حجوزات في هذا اليوم</p>
              ) : (
                <div className="space-y-2">
                  {items.map(b => (
                    <BookingCard
                      key={b.BookingID}
                      booking={b}
                      onCancelClick={setConfirmTarget}
                      onRestoreClick={setRestoreTarget}
                      cancelLoading={cancelLoading && confirmTarget?.BookingID === b.BookingID}
                      restoreLoading={restoreLoading && restoreTarget?.BookingID === b.BookingID}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
          </>
        )}
      </div>

      {/* ── Confirm dialog for cancel ───────────────────────────────── */}
      {confirmTarget && (
        <ConfirmDialog
          bookingId={confirmTarget.BookingID}
          onConfirm={handleCancel}
          onCancel={() => { if (!cancelLoading) setConfirmTarget(null); }}
          loading={cancelLoading}
        />
      )}

      {/* ── Confirm dialog for restore ───────────────────────────────── */}
      {restoreTarget && (
        <RestoreConfirmDialog
          bookingId={restoreTarget.BookingID}
          onConfirm={handleRestore}
          onCancel={() => { if (!restoreLoading) setRestoreTarget(null); }}
          loading={restoreLoading}
        />
      )}

      {/* ── Create booking modal ────────────────────────────────────── */}
      <CreateBookingModal
        open={createModalOpen}
        branchCode={activeBranchCode}
        onClose={() => setCreateModalOpen(false)}
        onSuccess={(code) => {
          setCreateModalOpen(false);
          addToast('success', code ? `تم إنشاء الحجز بنجاح · ${code}` : 'تم إنشاء الحجز بنجاح');
          fetchData();
        }}
      />

      {/* ── Toasts ──────────────────────────────────────────────────── */}
      <div className="fixed bottom-4 left-4 z-50 flex flex-col gap-2 w-72">
        {toasts.map(t => (
          <div
            key={t.id}
            className={`flex items-center gap-3 px-4 py-3 rounded-xl border shadow-xl text-sm font-medium
              ${t.type === 'success'
                ? 'bg-success-soft border-success/40 text-success'
                : 'bg-destructive-soft border-destructive/40 text-destructive'}`}
          >
            {t.type === 'success'
              ? <CheckCircle2 size={15} className="shrink-0" />
              : <AlertCircle size={15} className="shrink-0" />}
            <span className="flex-1">{t.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
