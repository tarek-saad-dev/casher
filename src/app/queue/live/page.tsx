'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Play, CheckCircle2, SkipForward, XCircle, PhoneCall,
  ArrowLeftRight, Clock, User, RefreshCw, Plus, CalendarDays,
  AlertCircle, Loader2, Volume2, Inbox, MoreHorizontal,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { speakQueueTicket, stopQueueSpeech } from '@/lib/queueVoice';
import { fetchWithTimeout, isTimeoutError } from '@/lib/fetchWithTimeout';
import type { QueueVoiceOptions } from '@/lib/queueVoice';

// ─── Business date helper (shared logic with server) ─────────────────────────
const BUSINESS_DAY_CUTOFF_HOUR = 4;
function getCairoBusinessDate(): string {
  const now = new Date();
  const cairoHour = parseInt(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false }).format(now),
    10
  );
  if (cairoHour < BUSINESS_DAY_CUTOFF_HOUR) {
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return yesterday.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  }
  return now.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
}


// ─── Types ────────────────────────────────────────────────────────────────────
type TicketStatus = 'waiting' | 'called' | 'arrived' | 'in_service' | 'done' | 'skipped' | 'cancelled' | 'no_show';
type EffectiveStatus = TicketStatus | 'expired_candidate' | 'no_show_candidate' | 'overdue_finish_required';

interface Ticket {
  QueueTicketID: number;
  TicketCode: string;
  TicketNumber: number;
  TicketPrefix: string;
  ClientID: number | null;
  EmpID: number | null;
  BookingID: number | null;
  QueueDate: string;
  CreatedTime: string;
  Status: TicketStatus;
  Source: string;
  Priority: number;
  CalledAt: string | null;
  ArrivedAt: string | null;
  ServiceStartedAt: string | null;
  ServiceEndedAt: string | null;
  ClientName: string | null;
  ClientMobile: string | null;
  EmpName: string | null;
  Notes: string | null;
  // Lifecycle fields from API
  effectiveStatus?: EffectiveStatus;
  isBlockingAvailability?: boolean;
  isCountingAhead?: boolean;
  needsOperatorAction?: boolean;
  overdueMinutes?: number;
  expectedStartAt?: string | null;
  expectedEndAt?: string | null;
  durationMinutes?: number;
}

interface Barber {
  EmpID: number;
  EmpName: string;
}

// ─── Status config ────────────────────────────────────────────────────────────
const STATUS_CONFIG: Record<TicketStatus, { label: string; color: string; bg: string; dot: string }> = {
  waiting: { label: 'انتظار', color: 'var(--warning)', bg: 'var(--warning-soft)', dot: 'var(--warning)' },
  called: { label: 'تم النداء', color: 'var(--info)', bg: 'var(--info-soft)', dot: 'var(--info)' },
  arrived: { label: 'حضر', color: 'var(--success)', bg: 'var(--success-soft)', dot: 'var(--success)' },
  in_service: { label: 'في الخدمة', color: 'var(--brand)', bg: 'var(--brand-soft)', dot: 'var(--brand)' },
  done: { label: 'انتهى', color: 'var(--muted-foreground)', bg: 'var(--muted)', dot: 'var(--muted-foreground)' },
  skipped: { label: 'تخطى', color: 'var(--destructive)', bg: 'var(--destructive-soft)', dot: 'var(--destructive)' },
  cancelled: { label: 'ملغي', color: 'var(--muted-foreground)', bg: 'var(--muted)', dot: 'var(--muted-foreground)' },
  no_show: { label: 'لم يحضر', color: 'var(--destructive)', bg: 'var(--destructive-soft)', dot: 'var(--destructive)' },
};

const LIVE_STATUSES: TicketStatus[] = ['waiting', 'called', 'arrived', 'in_service', 'skipped'];
const DONE_STATUSES: TicketStatus[] = ['done', 'cancelled', 'no_show'];
const EFFECTIVE_LIVE: Set<string> = new Set(['waiting', 'called', 'arrived', 'in_service', 'skipped', 'expired_candidate', 'no_show_candidate', 'overdue_finish_required']);
const EFFECTIVE_DONE: Set<string> = new Set(['done', 'cancelled', 'no_show']);

// ─── Action helpers ────────────────────────────────────────────────────────────
function getActions(status: TicketStatus): { action: string; label: string; icon: React.ReactNode; color: string }[] {
  const acts = [];
  if (status === 'waiting' || status === 'skipped') {
    acts.push({ action: 'called',     label: 'نداء',          icon: <PhoneCall size={13} />, color: 'var(--info)' });
    acts.push({ action: 'in_service', label: 'بدء الخدمة',    icon: <Play size={13} />,      color: 'var(--brand)' });
  }
  if (status === 'called') {
    acts.push({ action: 'arrived',    label: 'حضر',           icon: <User size={13} />,      color: 'var(--success)' });
    acts.push({ action: 'in_service', label: 'بدء الخدمة',    icon: <Play size={13} />,      color: 'var(--brand)' });
    acts.push({ action: 'skipped',    label: 'تخطى',          icon: <SkipForward size={13}/>, color: 'var(--destructive)' });
  }
  if (status === 'arrived') {
    acts.push({ action: 'in_service', label: 'بدء الخدمة',    icon: <Play size={13} />,      color: 'var(--brand)' });
  }
  if (status === 'in_service') {
    acts.push({ action: 'done',       label: 'انتهى',         icon: <CheckCircle2 size={13}/>,color: 'var(--success)' });
  }
  // Transfer always available for active
  if (LIVE_STATUSES.includes(status)) {
    acts.push({ action: 'transfer',   label: 'نقل حلاق',      icon: <ArrowLeftRight size={13}/>, color: 'var(--warning)' });
    acts.push({ action: 'cancelled',  label: 'إلغاء',         icon: <XCircle size={13}/>,    color: 'var(--destructive)' });
  }
  return acts;
}

// ─── Transfer modal ────────────────────────────────────────────────────────────
function TransferModal({
  ticket, barbers, onConfirm, onClose,
}: {
  ticket: Ticket; barbers: Barber[];
  onConfirm: (empId: number) => void; onClose: () => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        className="rounded-2xl border p-6 w-[min(20rem,calc(100vw-2rem))] shadow-lg"
        style={{ background: 'var(--card)', borderColor: 'var(--border)' }}
        onClick={e => e.stopPropagation()}
      >
        <h3 className="text-base font-bold text-foreground mb-1">نقل إلى حلاق آخر</h3>
        <p className="text-xs text-muted-foreground mb-4">تذكرة: <bdi className="text-warning font-bold">{ticket.TicketCode}</bdi> — {ticket.ClientName || 'عميل غير معروف'}</p>
        <div className="flex flex-col gap-2 mb-4 max-h-48 overflow-y-auto">
          {barbers.filter(b => b.EmpID !== ticket.EmpID).map(b => (
            <button
              key={b.EmpID}
              onClick={() => setSelected(b.EmpID)}
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl border text-right transition-all"
              style={{
                background: selected === b.EmpID ? 'color-mix(in srgb, var(--warning) 15%, transparent)' : 'var(--surface-muted)',
                borderColor: selected === b.EmpID ? 'color-mix(in srgb, var(--warning) 50%, transparent)' : 'var(--border)',
                color: selected === b.EmpID ? 'var(--warning)' : 'var(--foreground)',
              }}
            >
              <div className="w-7 h-7 rounded-full bg-muted flex items-center justify-center text-xs font-bold text-foreground">
                {b.EmpName.charAt(0)}
              </div>
              <span className="text-sm">{b.EmpName}</span>
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => selected && onConfirm(selected)}
            disabled={!selected}
            className="flex-1 py-2 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
            style={{ background: selected ? 'var(--primary)' : 'var(--muted)', color: selected ? 'var(--primary-foreground)' : 'var(--muted-foreground)' }}
          >تأكيد النقل</button>
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-sm text-muted-foreground hover:text-foreground border border-border">إلغاء</button>
        </div>
      </div>
    </div>
  );
}

// ─── Ticket card ───────────────────────────────────────────────────────────────
function TicketCard({
  ticket, barbers, onAction, loading,
}: {
  ticket: Ticket; barbers: Barber[];
  onAction: (id: number, action: string, extra?: Record<string, unknown>) => void;
  loading: boolean;
}) {
  const [showTransfer, setShowTransfer] = useState(false);
  const [speaking,     setSpeaking]     = useState(false);
  const [voiceError,   setVoiceError]   = useState<string | null>(null);
  const cfg = STATUS_CONFIG[ticket.Status] ?? STATUS_CONFIG.waiting;
  const actions = getActions(ticket.Status);
  const isDone = DONE_STATUSES.includes(ticket.Status);

  const elapsedMin = ticket.ServiceStartedAt
    ? Math.floor((Date.now() - new Date(ticket.ServiceStartedAt).getTime()) / 60000)
    : ticket.CalledAt
      ? Math.floor((Date.now() - new Date(ticket.CalledAt).getTime()) / 60000)
      : null;

  const handleVoice = async () => {
    if (speaking) { stopQueueSpeech(); setSpeaking(false); return; }
    setVoiceError(null);
    setSpeaking(true);
    try {
      const opts: QueueVoiceOptions = { provider: 'azure' };
      await speakQueueTicket({
        TicketCode: ticket.TicketCode,
        ClientName: ticket.ClientName,
        EmpName:    ticket.EmpName,
      }, opts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'NO_SPEECH_SYNTHESIS' || msg === 'BOTH_FAILED') {
        setVoiceError('تعذر تشغيل النداء الصوتي');
        setTimeout(() => setVoiceError(null), 3500);
      } else {
        setVoiceError('تعذر تشغيل النداء الصوتي الاحترافي');
        setTimeout(() => setVoiceError(null), 3500);
      }
    } finally {
      setSpeaking(false);
    }
  };

  return (
    <>
      <div
        className="rounded-xl border transition-all"
        style={{
          background: cfg.bg,
          borderColor: isDone ? 'var(--border)' : `color-mix(in srgb, ${cfg.dot} 35%, transparent)`,
          opacity: isDone ? 0.55 : 1,
        }}
      >
        {/* Header row */}
        <div className="flex items-center justify-between px-3 pt-3 pb-2">
          <div className="flex items-center gap-2">
            <span
              className="text-xl font-black tracking-tight"
              style={{ color: cfg.color }}
            ><bdi>{ticket.TicketCode}</bdi></span>
            {ticket.Priority > 0 && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-warning-soft text-warning border border-warning/30">أولوية</span>
            )}
            {ticket.Source === 'booking' && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-info-soft text-info border border-info/30">حجز</span>
            )}
            {ticket.needsOperatorAction && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-destructive-soft text-destructive border border-destructive/30 animate-pulse">
                {ticket.effectiveStatus === 'overdue_finish_required' ? <>متأخر <bdi>{ticket.overdueMinutes}</bdi> د</> : 'يحتاج إجراء'}
              </span>
            )}
          </div>
          <span
            className="text-[11px] px-2 py-0.5 rounded-full font-medium"
            style={{ background: cfg.bg, color: cfg.color, border: `1px solid color-mix(in srgb, ${cfg.color} 30%, transparent)` }}
          >{cfg.label}</span>
        </div>

        {/* Client info */}
        <div className="px-3 pb-2">
          <p className="text-sm font-semibold text-foreground leading-tight">
            {ticket.ClientName || <span className="text-muted-foreground">عميل غير محدد</span>}
          </p>
          {ticket.ClientMobile && (
            <p dir="ltr" className="text-[11px] text-muted-foreground mt-0.5 text-right tabular-nums">{ticket.ClientMobile}</p>
          )}
        </div>

        {/* Timer */}
        {elapsedMin !== null && !isDone && (
          <div className="px-3 pb-2 flex items-center gap-1.5">
            <Clock size={11} className="text-muted-foreground" />
            <span className="text-[11px] text-muted-foreground"><bdi className="tabular-nums">{elapsedMin}</bdi> دقيقة</span>
          </div>
        )}

        {/* Actions — Declutter (Worker E): only the status-progression
            actions stay on the card; نقل حلاق / نداء صوتي / إلغاء live in
            the overflow menu (إلغاء separated as destructive). This also
            removes the duplicate «نداء» label (status call vs voice call). */}
        {!isDone && (
          <div className="px-3 pb-3 flex flex-wrap items-center gap-1.5">
            {actions
              .filter(act => act.action !== 'transfer' && act.action !== 'cancelled')
              .map(act => (
                <button
                  key={act.action}
                  onClick={() => onAction(ticket.QueueTicketID, act.action)}
                  disabled={loading}
                  className="flex min-h-10 items-center gap-1 px-3 py-1 rounded-lg text-xs sm:min-h-0 sm:px-2 sm:text-[11px] font-medium border transition-all disabled:opacity-40"
                  style={{ color: act.color, borderColor: `color-mix(in srgb, ${act.color} 30%, transparent)`, background: `color-mix(in srgb, ${act.color} 10%, transparent)` }}
                >
                  {act.icon}{act.label}
                </button>
              ))}

            {speaking && (
              <button
                onClick={handleVoice}
                title="إيقاف النداء"
                className="flex min-h-10 items-center gap-1 px-3 py-1 rounded-lg text-xs sm:min-h-0 sm:px-2 sm:text-[11px] font-medium border transition-all"
                style={{ color: 'var(--destructive)', borderColor: 'color-mix(in srgb, var(--destructive) 40%, transparent)', background: 'color-mix(in srgb, var(--destructive) 10%, transparent)' }}
              >
                <Loader2 size={11} className="animate-spin" /> جاري النداء... إيقاف
              </button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={loading}
                  aria-label="المزيد من إجراءات التذكرة"
                  title="المزيد"
                  className="ms-auto flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-border text-muted-foreground transition-all hover:text-foreground disabled:opacity-40 sm:min-h-0 sm:min-w-0 sm:px-2 sm:py-1"
                >
                  <MoreHorizontal size={14} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem
                  onSelect={() => setShowTransfer(true)}
                  disabled={loading}
                  className="min-h-11 gap-2"
                >
                  <ArrowLeftRight size={14} aria-hidden /> نقل حلاق
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => void handleVoice()}
                  disabled={loading}
                  className="min-h-11 gap-2"
                >
                  <Volume2 size={14} aria-hidden /> {speaking ? 'إيقاف النداء الصوتي' : 'نداء صوتي'}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={() => onAction(ticket.QueueTicketID, 'cancelled')}
                  disabled={loading}
                  className="min-h-11 gap-2 text-destructive focus:text-destructive"
                >
                  <XCircle size={14} aria-hidden /> إلغاء التذكرة
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {voiceError && (
              <span className="text-[10px] text-destructive w-full mt-0.5">{voiceError}</span>
            )}
          </div>
        )}
      </div>

      {showTransfer && (
        <TransferModal
          ticket={ticket}
          barbers={barbers}
          onConfirm={(empId) => { onAction(ticket.QueueTicketID, 'transfer', { transferEmpId: empId }); setShowTransfer(false); }}
          onClose={() => setShowTransfer(false)}
        />
      )}
    </>
  );
}

// ─── Barber column ────────────────────────────────────────────────────────────
function BarberColumn({
  barber, tickets, barbers, onAction, loadingId,
}: {
  barber: Barber; tickets: Ticket[]; barbers: Barber[];
  onAction: (id: number, action: string, extra?: Record<string, unknown>) => void;
  loadingId: number | null;
}) {
  const live = tickets.filter(t => LIVE_STATUSES.includes(t.Status));
  const done = tickets.filter(t => DONE_STATUSES.includes(t.Status));
  const current = tickets.find(t => t.Status === 'in_service');

  return (
    <div
      className="rounded-2xl border flex flex-col min-w-[260px] flex-shrink-0"
      style={{ background: 'var(--card)', borderColor: 'var(--border)', width: 280 }}
    >
      {/* Barber header */}
      <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-full flex items-center justify-center text-sm font-black"
              style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
            >
              {barber.EmpName.charAt(0)}
            </div>
            <div>
              <p className="text-sm font-bold text-foreground">{barber.EmpName}</p>
              <p className="text-[11px] text-muted-foreground">
                {live.length} في الانتظار · {done.length} انتهى
              </p>
            </div>
          </div>
          {current && (
            <span className="text-[10px] px-2 py-1 rounded-full bg-brand-soft text-brand border border-brand/30 animate-pulse">
              في الخدمة
            </span>
          )}
        </div>
      </div>

      {/* Live queue */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-2 scrollbar-luxury-v" style={{ maxHeight: 'min(580px, 65dvh)' }}>
        {live.length === 0 && done.length === 0 && (
          <div className="text-center py-8 px-3">
            <Inbox size={22} className="mx-auto mb-2 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium text-muted-foreground">لا تذاكر لهذا الحلاق اليوم</p>
            <p className="text-[11px] text-muted-foreground mt-1">ستظهر هنا التذاكر الجديدة فور إنشائها أو نقلها إليه.</p>
          </div>
        )}
        {live.map(t => (
          <TicketCard
            key={t.QueueTicketID}
            ticket={t}
            barbers={barbers}
            onAction={onAction}
            loading={loadingId === t.QueueTicketID}
          />
        ))}
        {done.length > 0 && (
          <>
            <div className="text-[11px] text-muted-foreground pt-1 pb-0.5 font-medium">المنجزون ({done.length})</div>
            {done.map(t => (
              <TicketCard
                key={t.QueueTicketID}
                ticket={t}
                barbers={barbers}
                onAction={onAction}
                loading={loadingId === t.QueueTicketID}
              />
            ))}
          </>
        )}
      </div>
    </div>
  );
}

// ─── Unassigned column ─────────────────────────────────────────────────────────
function UnassignedColumn({
  tickets, barbers, onAction, loadingId,
}: {
  tickets: Ticket[]; barbers: Barber[];
  onAction: (id: number, action: string, extra?: Record<string, unknown>) => void;
  loadingId: number | null;
}) {
  if (!tickets.length) return null;
  return (
    <div
      className="rounded-2xl border flex flex-col min-w-[260px] flex-shrink-0"
      style={{ background: 'var(--card)', borderColor: 'var(--border)', width: 280 }}
    >
      <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-full flex items-center justify-center bg-muted border border-border">
            <AlertCircle size={16} className="text-muted-foreground" />
          </div>
          <div>
            <p className="text-sm font-bold text-muted-foreground">غير محدد الحلاق</p>
            <p className="text-[11px] text-muted-foreground">{tickets.length} تذكرة</p>
          </div>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-2 scrollbar-luxury-v" style={{ maxHeight: 'min(580px, 65dvh)' }}>
        {tickets.map(t => (
          <TicketCard key={t.QueueTicketID} ticket={t} barbers={barbers} onAction={onAction} loading={loadingId === t.QueueTicketID} />
        ))}
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function QueueLivePage() {
  const router = useRouter();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [barbers, setBarbers] = useState<Barber[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingId, setLoadingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
  const [filterStatus, setFilterStatus] = useState<string>('active');
  const [refreshing, setRefreshing] = useState(false);
  const [slowLoad, setSlowLoad] = useState(false);

  const today = getCairoBusinessDate();

  const fetchData = useCallback(async () => {
    setRefreshing(true);
    try {
      const [tRes, bRes] = await Promise.all([
        fetchWithTimeout(`/api/queue?date=${today}`),
        fetchWithTimeout('/api/employees'),
      ]);
      const tData = await tRes.json();
      const bData = await bRes.json();
      const tickets = tData.tickets || [];
      if (process.env.NODE_ENV !== 'production') {
        console.log('[queue live] tickets', tickets.map((t: Ticket) => ({ id: t.QueueTicketID, code: t.TicketCode, status: t.Status, date: t.QueueDate })));
      }
      setTickets(tickets);
      setBarbers(Array.isArray(bData) ? bData.filter((b: Barber & { isActive?: number }) => b.isActive !== 0) : []);
      setLastRefresh(new Date());
      setError(null);
    } catch (err) {
      setError(isTimeoutError(err)
        ? 'انتهت مهلة الاتصال — تحقق من الشبكة ثم أعد المحاولة'
        : 'فشل تحميل البيانات');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [today]);

  // Slow-connection hint while the first load is still pending
  useEffect(() => {
    if (!loading) { setSlowLoad(false); return; }
    const timer = setTimeout(() => setSlowLoad(true), 6000);
    return () => clearTimeout(timer);
  }, [loading]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // Auto-refresh every 30 seconds
  useEffect(() => {
    const interval = setInterval(fetchData, 30000);
    return () => clearInterval(interval);
  }, [fetchData]);

  const handleAction = async (id: number, action: string, extra: Record<string, unknown> = {}) => {
    setLoadingId(id);
    setError(null);
    try {
      const res = await fetchWithTimeout(`/api/queue/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      if (!res.ok) {
        const d = await res.json();
        setError(d.error || 'فشل تحديث الحالة');
        return;
      }
      await fetchData();
    } catch (err) {
      setError(isTimeoutError(err)
        ? 'انتهت مهلة الاتصال — لم يتم تأكيد تحديث الحالة، تحقق من الشبكة وأعد المحاولة'
        : 'فشل تحديث الحالة — تحقق من الاتصال وأعد المحاولة');
    } finally {
      setLoadingId(null);
    }
  };

  // Group tickets by barber (use effectiveStatus for filtering)
  const grouped = new Map<number | null, Ticket[]>();
  const filteredTickets = filterStatus === 'active'
    ? tickets.filter(t => EFFECTIVE_LIVE.has(t.effectiveStatus || t.Status))
    : filterStatus === 'done'
      ? tickets.filter(t => EFFECTIVE_DONE.has(t.effectiveStatus || t.Status))
      : tickets;

  for (const t of filteredTickets) {
    const key = t.EmpID;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(t);
  }

  const waitingCount   = tickets.filter(t => t.Status === 'waiting').length;
  const inServiceCount = tickets.filter(t => t.Status === 'in_service').length;
  const doneCount      = tickets.filter(t => t.Status === 'done').length;

  return (
    <div className="h-full min-h-0 min-w-0 flex flex-col bg-background" dir="rtl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-6 py-3 sm:py-4 border-b border-border shrink-0">
        <div>
          <h1 className="text-lg font-black text-foreground tracking-tight">لوحة الانتظار المباشرة</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            آخر تحديث: <bdi className="tabular-nums">{lastRefresh.toLocaleTimeString('ar-EG')}</bdi> — <bdi className="tabular-nums">{today}</bdi>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <button
            onClick={() => fetchData()}
            disabled={refreshing}
            aria-label="تحديث"
            className="grid size-11 place-items-center rounded-xl border border-border text-muted-foreground hover:text-foreground hover:border-border transition-all disabled:opacity-50"
            title="تحديث"
          >
            <RefreshCw size={15} className={refreshing ? 'animate-spin' : undefined} />
          </button>
          <button
            onClick={() => router.push('/queue/new')}
            className="flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-all"
            style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
          >
            <Plus size={15} />
            تذكرة جديدة
          </button>
          {/* Declutter (Worker E): one primary (تذكرة جديدة); booking is a
              quiet secondary — it also lives in nav + the empty state. */}
          <button
            onClick={() => router.push('/bookings/new')}
            className="flex min-h-11 items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-all"
          >
            <CalendarDays size={15} />
            حجز جديد
          </button>
        </div>
      </div>

      {/* Filter tabs + stats chips: horizontal scroll with edge fade on mobile, wraps on larger screens */}
      <div className="overflow-x-auto scrollbar-none scroll-fade-x sm:overflow-visible border-b border-border shrink-0">
      <div className="flex w-max items-center gap-2 ps-3 pe-8 sm:w-auto sm:flex-wrap sm:px-6 py-3">
        {[
          { key: 'active', label: `النشطون · ${waitingCount + inServiceCount}` },
          { key: 'done',   label: `المنجزون · ${doneCount}` },
          { key: 'all',    label: 'الكل'     },
        ].map(tab => (
          <button
            key={tab.key}
            onClick={() => setFilterStatus(tab.key)}
            className="min-h-11 shrink-0 px-4 py-1.5 rounded-xl text-xs font-semibold border transition-all"
            style={filterStatus === tab.key
              ? { background: 'color-mix(in srgb, var(--primary) 15%, transparent)', color: 'var(--primary)', borderColor: 'color-mix(in srgb, var(--primary) 40%, transparent)' }
              : { background: 'transparent', color: 'var(--muted-foreground)', borderColor: 'var(--border)' }
            }
          >{tab.label}</button>
        ))}
      </div>
      </div>

      {/* Body */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center px-4" role="status" aria-live="polite">
          <div className="text-center">
            <Loader2 className="animate-spin text-warning mx-auto mb-3" size={32} />
            <p className="text-sm font-medium text-muted-foreground">جارٍ تحميل لوحة الانتظار…</p>
            {slowLoad && (
              <p className="text-xs text-muted-foreground mt-2">الاتصال بطيء — ما زلنا نحاول، وستظهر رسالة خطأ مع زر إعادة محاولة إذا انتهت المهلة.</p>
            )}
          </div>
        </div>
      ) : error && tickets.length === 0 && barbers.length === 0 ? (
        <div className="flex-1 flex items-center justify-center px-4" role="alert">
          <div className="text-center max-w-sm">
            <AlertCircle className="text-destructive mx-auto mb-3" size={32} />
            <p className="text-destructive font-semibold">{error}</p>
            <button
              onClick={() => fetchData()}
              disabled={refreshing}
              className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl border border-border px-5 py-2 text-sm font-semibold text-foreground transition-all disabled:opacity-50"
            >
              <RefreshCw size={15} className={refreshing ? 'animate-spin' : undefined} />
              إعادة المحاولة
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Refresh failed but stale data is still on screen */}
          {error && (
            <div className="mx-3 sm:mx-6 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive-soft px-3 py-2 shrink-0" role="alert">
              <p className="text-xs font-medium text-destructive">{error} — المعروض الآن هو آخر بيانات تم تحميلها.</p>
              <button
                onClick={() => fetchData()}
                disabled={refreshing}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-destructive underline disabled:opacity-50"
              >
                <RefreshCw size={13} className={refreshing ? 'animate-spin' : undefined} />
                إعادة المحاولة
              </button>
            </div>
          )}
          {filteredTickets.length === 0 ? (
            <div className="flex-1 flex items-center justify-center px-4 py-10" role="status">
              <div className="text-center max-w-sm">
                <div className="mx-auto mb-4 grid size-14 place-items-center rounded-2xl bg-muted border border-border">
                  <Inbox size={26} className="text-muted-foreground" aria-hidden />
                </div>
                <p className="text-base font-bold text-foreground">
                  {filterStatus === 'done'
                    ? 'لا توجد تذاكر منجزة بعد اليوم'
                    : filterStatus === 'all'
                      ? 'لا توجد تذاكر لهذا اليوم بعد'
                      : 'لا يوجد عملاء في الانتظار الآن'}
                </p>
                <p className="text-sm text-muted-foreground mt-2 leading-relaxed">
                  {filterStatus === 'done'
                    ? 'عند إنهاء أول خدمة ستظهر التذكرة هنا. يمكنك متابعة العملاء الحاليين من تبويب «النشطون».'
                    : 'أنشئ تذكرة انتظار لعميل حاضر في الصالون، أو أضف حجزًا لموعد قادم — وستظهر التذكرة هنا مباشرة، وتتحدث اللوحة تلقائيًا كل ٣٠ ثانية.'}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    onClick={() => router.push('/queue/new')}
                    className="flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-all"
                    style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
                  >
                    <Plus size={15} />
                    تذكرة جديدة
                  </button>
                  {filterStatus === 'done' ? (
                    <button
                      onClick={() => setFilterStatus('active')}
                      className="flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold border border-info/40 text-info hover:bg-info-soft transition-all"
                    >
                      عرض النشطين
                    </button>
                  ) : (
                    <button
                      onClick={() => router.push('/bookings/new')}
                      className="flex min-h-11 items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold border border-info/40 text-info hover:bg-info-soft transition-all"
                    >
                      <CalendarDays size={15} />
                      حجز جديد
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-auto scrollbar-luxury">
              <div className="flex gap-4 p-3 sm:p-6 h-full" style={{ minWidth: 'max-content', alignItems: 'flex-start' }}>
                {/* Unassigned */}
                <UnassignedColumn
                  tickets={grouped.get(null) || []}
                  barbers={barbers}
                  onAction={handleAction}
                  loadingId={loadingId}
                />

                {/* Per-barber columns */}
                {barbers.map(b => {
                  const bTickets = grouped.get(b.EmpID) || [];
                  if (!bTickets.length && filterStatus !== 'all') return null;
                  return (
                    <BarberColumn
                      key={b.EmpID}
                      barber={b}
                      tickets={filterStatus === 'all' ? (grouped.get(b.EmpID) || []) : bTickets}
                      barbers={barbers}
                      onAction={handleAction}
                      loadingId={loadingId}
                    />
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
