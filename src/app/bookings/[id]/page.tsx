'use client';

import { useState, useEffect, use } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowRight, User, Clock, Calendar, Phone, Scissors,
  CheckCircle2, XCircle, Ticket, FileText, RefreshCw,
  AlertCircle, Loader2, Edit2, CalendarDays,
} from 'lucide-react';

type BookingStatus =
  | 'pending' | 'confirmed' | 'arrived' | 'queued'
  | 'in_service' | 'completed' | 'cancelled' | 'no_show' | 'rescheduled';

interface Booking {
  BookingID: number;
  ClientName: string | null;
  ClientMobile: string | null;
  EmpName: string | null;
  BookingDate: string;
  StartTime: string;
  EndTime: string | null;
  Status: BookingStatus;
  Source: string;
  Notes: string | null;
  QueueTicketID: number | null;
  OldInvID: number | null;
  ConvertedInvID: number | null;
  ConvertedInvType: string | null;
  CancelReason: string | null;
  CreatedAt: string;
}

interface BookingService {
  BookingServiceID: number;
  ProName: string | null;
  EmpName: string | null;
  Qty: number;
  Price: number;
  DurationMinutes: number | null;
}

const STATUS_CONFIG: Record<BookingStatus, { label: string; color: string; bg: string }> = {
  pending:    { label: 'معلق',       color: 'var(--muted-foreground)', bg: 'var(--surface-muted)' },
  confirmed:  { label: 'مؤكد',      color: 'var(--info)', bg: 'var(--info-soft)'  },
  arrived:    { label: 'حضر',        color: 'var(--success)', bg: 'var(--success-soft)'  },
  queued:     { label: 'في الطابور', color: 'var(--warning)', bg: 'var(--warning-soft)'  },
  in_service: { label: 'في الخدمة', color: 'var(--brand)', bg: 'var(--brand-soft)'  },
  completed:  { label: 'مكتمل',     color: 'var(--success)', bg: 'var(--success-soft)'  },
  cancelled:  { label: 'ملغي',      color: 'var(--muted-foreground)', bg: 'var(--surface-muted)' },
  no_show:    { label: 'لم يحضر',   color: 'var(--destructive)', bg: 'var(--destructive-soft)'    },
  rescheduled:{ label: 'أُعيد جدولة',color: 'var(--info)', bg: 'var(--info-soft)'   },
};

const SOURCE_LABELS: Record<string, string> = {
  walk_in: 'حضور مباشر', phone: 'هاتف', whatsapp: 'واتساب', website: 'موقع', admin: 'إدارة',
};

export default function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();

  const [booking, setBooking]    = useState<Booking | null>(null);
  const [services, setServices]  = useState<BookingService[]>([]);
  const [loading, setLoading]    = useState(true);
  const [actLoading, setActLoading] = useState(false);
  const [error, setError]        = useState<string | null>(null);

  // Convert modal
  const [showConvert, setShowConvert] = useState(false);
  const [paymentMethods, setPaymentMethods] = useState<{ PaymentMethodID: number; PayMethodName: string }[]>([]);
  const [selectedPM, setSelectedPM] = useState<number | null>(null);
  const [converting, setConverting] = useState(false);

  // Reschedule modal
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState('');
  const [rescheduleTime, setRescheduleTime] = useState('');

  // Cancel modal
  const [showCancel, setShowCancel]     = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res  = await fetch(`/api/bookings/${id}`);
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'فشل تحميل الحجز'); return; }
      setBooking(data.booking);
      setServices(data.services);
    } catch {
      setError('خطأ في الاتصال');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
    fetch('/api/payment-methods').then(r => r.json()).then(d => {
      setPaymentMethods(Array.isArray(d) ? d : d.methods || []);
    });
  }, [id]);

  const doAction = async (action: string, extra: Record<string, unknown> = {}) => {
    setActLoading(true);
    try {
      const res  = await fetch(`/api/bookings/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || 'فشل'); return; }
      fetchData();
    } finally {
      setActLoading(false);
    }
  };

  const doConvert = async () => {
    setConverting(true);
    try {
      const res  = await fetch(`/api/bookings/${id}/convert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentMethodId: selectedPM }),
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || 'فشل التحويل'); return; }
      setShowConvert(false);
      fetchData();
    } finally {
      setConverting(false);
    }
  };

  const doAddToQueue = async () => {
    setActLoading(true);
    try {
      // First mark arrived
      if (booking?.Status === 'confirmed' || booking?.Status === 'pending') {
        await fetch(`/api/bookings/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'arrive' }),
        });
      }
      // Create queue ticket
      const res = await fetch('/api/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: parseInt(id) }),
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || 'فشل إضافة للطابور'); return; }
      // Mark booking as queued
      await fetch(`/api/bookings/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'queue' }),
      });
      fetchData();
      alert(`تم إضافة التذكرة: ${data.ticketCode}`);
    } finally {
      setActLoading(false);
    }
  };

  if (loading) return (
    <div className="flex items-center justify-center h-full bg-background">
      <Loader2 className="animate-spin text-primary" size={32} />
    </div>
  );

  if (error || !booking) return (
    <div className="flex flex-col items-center justify-center h-full bg-background text-center px-4">
      <AlertCircle size={32} className="text-destructive mb-3" />
      <p className="text-destructive font-semibold mb-2">{error || 'حجز غير موجود'}</p>
      <button onClick={() => router.push('/bookings')} className="text-sm text-primary underline">العودة للحجوزات</button>
    </div>
  );

  const cfg = STATUS_CONFIG[booking.Status] ?? STATUS_CONFIG.pending;
  const totalPrice = services.reduce((s, sv) => s + sv.Price * sv.Qty, 0);
  const totalDuration = services.reduce((s, sv) => s + (sv.DurationMinutes || 30) * sv.Qty, 0);
  const st = booking.Status;
  const isTerminal = ['cancelled', 'no_show', 'completed'].includes(st);

  return (
    <div className="h-full flex flex-col bg-background" dir="rtl">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border shrink-0">
        <div className="flex items-center gap-3">
          <button onClick={() => router.push('/bookings')} className="p-1.5 rounded-lg hover:bg-surface-muted text-muted-foreground hover:text-foreground transition-all">
            <ArrowRight size={16} />
          </button>
          <div>
            <h1 className="text-base font-black text-foreground">تفاصيل الحجز #{booking.BookingID}</h1>
            <p className="text-xs text-muted-foreground">{new Date(booking.BookingDate).toLocaleDateString('ar-EG', { weekday:'long', year:'numeric', month:'long', day:'numeric' })}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={fetchData} className="p-2 rounded-xl border border-border text-muted-foreground hover:text-foreground transition-all">
            <RefreshCw size={14} />
          </button>
          <span className="px-3 py-1.5 rounded-full text-xs font-semibold" style={{ color: cfg.color, background: cfg.bg, border: '1px solid var(--border)' }}>
            {cfg.label}
          </span>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto scrollbar-luxury-v">
        <div className="max-w-2xl mx-auto p-6 space-y-5">

          {/* Actions */}
          {!isTerminal && (
            <div className="rounded-2xl border p-4" style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
              <p className="text-xs text-muted-foreground mb-3 font-semibold uppercase tracking-wide">الإجراءات</p>
              <div className="flex flex-wrap gap-2">
                {st === 'pending' && (
                  <ActionBtn label="تأكيد الحجز" color="var(--info)" icon={<CheckCircle2 size={13}/>} onClick={() => doAction('confirm')} loading={actLoading} />
                )}
                {['pending','confirmed'].includes(st) && (
                  <ActionBtn label="سجل الحضور" color="var(--success)" icon={<User size={13}/>} onClick={() => doAction('arrive')} loading={actLoading} />
                )}
                {['pending','confirmed','arrived'].includes(st) && (
                  <ActionBtn label="أضف للطابور" color="var(--warning)" icon={<Ticket size={13}/>} onClick={doAddToQueue} loading={actLoading} />
                )}
                {st === 'arrived' && (
                  <ActionBtn label="بدء الخدمة" color="var(--brand)" icon={<Scissors size={13}/>} onClick={() => doAction('start_service')} loading={actLoading} />
                )}
                {st === 'in_service' && (
                  <ActionBtn label="إنهاء الخدمة" color="var(--success)" icon={<CheckCircle2 size={13}/>} onClick={() => doAction('complete')} loading={actLoading} />
                )}
                {['in_service','completed'].includes(st) && !booking.ConvertedInvID && (
                  <ActionBtn label="تحويل لفاتورة" color="var(--primary)" icon={<FileText size={13}/>} onClick={() => setShowConvert(true)} loading={false} />
                )}
                <ActionBtn label="إعادة جدولة" color="var(--info)" icon={<CalendarDays size={13}/>} onClick={() => { setRescheduleDate(booking.BookingDate); setRescheduleTime(String(booking.StartTime).slice(0,5)); setShowReschedule(true); }} loading={false} />
                <ActionBtn label="لم يحضر" color="var(--destructive)" icon={<AlertCircle size={13}/>} onClick={() => doAction('no_show')} loading={actLoading} />
                <ActionBtn label="إلغاء" color="var(--destructive)" icon={<XCircle size={13}/>} onClick={() => setShowCancel(true)} loading={false} />
              </div>
            </div>
          )}

          {/* Converted invoice note */}
          {booking.ConvertedInvID && (
            <div className="rounded-xl p-3 bg-warning-soft border border-warning/25 flex items-center gap-2 text-sm text-warning">
              <FileText size={15} /> تم التحويل لفاتورة رقم #{booking.ConvertedInvID} ({booking.ConvertedInvType})
            </div>
          )}

          {/* Cancel reason */}
          {booking.CancelReason && (
            <div className="rounded-xl p-3 bg-destructive-soft border border-destructive/25 text-sm text-destructive">
              سبب الإلغاء: {booking.CancelReason}
            </div>
          )}

          {/* Info card */}
          <div className="rounded-2xl border p-5 space-y-4" style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
            <div className="grid grid-cols-2 gap-4">
              <InfoRow icon={<User size={14} className="text-muted-foreground"/>} label="العميل" value={booking.ClientName || '—'} />
              <InfoRow icon={<Phone size={14} className="text-muted-foreground"/>} label="الجوال" value={booking.ClientMobile || '—'} />
              <InfoRow icon={<Scissors size={14} className="text-muted-foreground"/>} label="الحلاق" value={booking.EmpName || 'غير محدد'} />
              <InfoRow icon={<Calendar size={14} className="text-muted-foreground"/>} label="التاريخ" value={new Date(booking.BookingDate).toLocaleDateString('ar-EG')} />
              <InfoRow icon={<Clock size={14} className="text-muted-foreground"/>} label="الوقت" value={`${String(booking.StartTime).slice(0,5)}${booking.EndTime ? ' — ' + String(booking.EndTime).slice(0,5) : ''}`} />
              <InfoRow icon={<Edit2 size={14} className="text-muted-foreground"/>} label="المصدر" value={SOURCE_LABELS[booking.Source] ?? booking.Source} />
            </div>
            {booking.Notes && (
              <div className="pt-2 border-t border-border">
                <p className="text-xs text-muted-foreground mb-1">ملاحظات</p>
                <p className="text-sm text-foreground">{booking.Notes}</p>
              </div>
            )}
          </div>

          {/* Services */}
          <div className="rounded-2xl border p-5" style={{ background: 'var(--card)', borderColor: 'var(--border)' }}>
            <p className="text-xs text-muted-foreground mb-3 font-semibold uppercase tracking-wide">الخدمات</p>
            {services.length === 0 ? (
              <p className="text-muted-foreground text-sm">لا توجد خدمات محددة</p>
            ) : (
              <div className="space-y-2">
                {services.map(svc => (
                  <div key={svc.BookingServiceID} className="flex items-center gap-3 p-3 rounded-xl bg-surface-muted border border-border">
                    <Scissors size={14} className="text-muted-foreground shrink-0" />
                    <div className="flex-1">
                      <p className="text-sm text-foreground font-medium">{svc.ProName || '—'}</p>
                      {svc.EmpName && <p className="text-xs text-muted-foreground">{svc.EmpName}</p>}
                    </div>
                    <div className="text-left">
                      <p className="text-sm font-semibold text-primary">{(svc.Price * svc.Qty).toFixed(2)} ر.س</p>
                      {svc.DurationMinutes && <p className="text-xs text-muted-foreground">{svc.DurationMinutes} د</p>}
                    </div>
                  </div>
                ))}
                <div className="flex justify-between items-center pt-2 border-t border-border">
                  <span className="text-xs text-muted-foreground">الإجمالي · {totalDuration} دقيقة</span>
                  <span className="text-base font-black text-primary">{totalPrice.toFixed(2)} ر.س</span>
                </div>
              </div>
            )}
          </div>

          {/* Legacy / Queue info */}
          {(booking.OldInvID || booking.QueueTicketID) && (
            <div className="rounded-xl border p-3 text-xs text-muted-foreground space-y-1" style={{ borderColor: 'var(--border)' }}>
              {booking.OldInvID && <p>فاتورة أصلية (قديم): #{booking.OldInvID}</p>}
              {booking.QueueTicketID && <p>تذكرة الطابور: #{booking.QueueTicketID}</p>}
            </div>
          )}
        </div>
      </div>

      {/* Convert modal */}
      {showConvert && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="rounded-2xl border p-6 w-80 shadow-2xl" style={{ background: 'var(--popover)', borderColor: 'var(--border)' }}>
            <h3 className="text-base font-bold text-foreground mb-4">تحويل لفاتورة</h3>
            <p className="text-xs text-muted-foreground mb-3">اختر طريقة الدفع</p>
            <div className="space-y-2 mb-5">
              {paymentMethods.map(pm => (
                <button
                  key={pm.PaymentMethodID}
                  onClick={() => setSelectedPM(pm.PaymentMethodID)}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl border text-right transition-all"
                  style={selectedPM === pm.PaymentMethodID
                    ? { borderColor: 'var(--primary)', background: 'var(--primary-soft)', color: 'var(--foreground)' }
                    : { borderColor: 'var(--border)', background: 'var(--card)', color: 'var(--foreground)' }
                  }
                >{pm.PayMethodName}</button>
              ))}
            </div>
            <div className="flex gap-2">
              <button
                onClick={doConvert}
                disabled={!selectedPM || converting}
                className="flex-1 py-2 rounded-xl text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
                style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
              >
                {converting ? <Loader2 size={14} className="animate-spin" /> : <FileText size={14} />}
                تحويل
              </button>
              <button onClick={() => setShowConvert(false)} className="px-4 py-2 rounded-xl text-sm text-muted-foreground border border-border">إلغاء</button>
            </div>
          </div>
        </div>
      )}

      {/* Reschedule modal */}
      {showReschedule && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="rounded-2xl border p-6 w-80 shadow-2xl" style={{ background: 'var(--popover)', borderColor: 'var(--border)' }}>
            <h3 className="text-base font-bold text-foreground mb-4">إعادة جدولة</h3>
            <div className="space-y-3 mb-5">
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">التاريخ الجديد</label>
                <input type="date" value={rescheduleDate} onChange={e => setRescheduleDate(e.target.value)} className="w-full bg-surface-muted border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary" />
              </div>
              <div>
                <label className="text-xs text-muted-foreground mb-1 block">الوقت الجديد</label>
                <input type="time" value={rescheduleTime} onChange={e => setRescheduleTime(e.target.value)} className="w-full bg-surface-muted border border-border rounded-xl px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary" />
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => { doAction('reschedule', { rescheduleDate, rescheduleTime }); setShowReschedule(false); }}
                disabled={!rescheduleDate || !rescheduleTime || actLoading}
                className="flex-1 py-2 rounded-xl text-sm font-semibold disabled:opacity-40"
                style={{ background: 'var(--primary)', color: 'var(--primary-foreground)' }}
              >تأكيد</button>
              <button onClick={() => setShowReschedule(false)} className="px-4 py-2 rounded-xl text-sm text-muted-foreground border border-border">إلغاء</button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel modal */}
      {showCancel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm">
          <div className="rounded-2xl border p-6 w-80 shadow-2xl" style={{ background: 'var(--popover)', borderColor: 'var(--border)' }}>
            <h3 className="text-base font-bold text-foreground mb-4">إلغاء الحجز</h3>
            <textarea
              value={cancelReason}
              onChange={e => setCancelReason(e.target.value)}
              placeholder="سبب الإلغاء (اختياري)"
              rows={3}
              className="w-full bg-surface-muted border border-border rounded-xl px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none resize-none mb-4"
            />
            <div className="flex gap-2">
              <button
                onClick={() => { doAction('cancel', { cancelReason: cancelReason || null }); setShowCancel(false); }}
                className="flex-1 py-2 rounded-xl text-sm font-semibold bg-destructive text-destructive-foreground"
              >تأكيد الإلغاء</button>
              <button onClick={() => setShowCancel(false)} className="px-4 py-2 rounded-xl text-sm text-muted-foreground border border-border">رجوع</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function InfoRow({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="flex items-start gap-2">
      <div className="mt-0.5 shrink-0">{icon}</div>
      <div>
        <p className="text-[11px] text-muted-foreground">{label}</p>
        <p className="text-sm text-foreground font-medium">{value}</p>
      </div>
    </div>
  );
}

function ActionBtn({ label, color, icon, onClick, loading }: {
  label: string; color: string; icon: React.ReactNode;
  onClick: () => void; loading: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={loading}
      className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-all disabled:opacity-40"
      style={{ color, borderColor: 'var(--border)', background: 'var(--card)' }}
    >
      {loading ? <Loader2 size={12} className="animate-spin" /> : icon}
      {label}
    </button>
  );
}
