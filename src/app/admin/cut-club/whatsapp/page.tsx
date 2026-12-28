'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, Loader2, MessageCircle } from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import { Switch } from '@/components/ui/switch';
import { buildSaleReceiptCoinsText } from '@/lib/cut-club/saleReceiptCoinsText';
import { buildMomentMessage } from '@/lib/cut-club/moments/momentText';
import type { WhatsAppControlId, WhatsAppControls } from '@/lib/cut-club/whatsappControlsModel';

type View = { ok: boolean; switches: WhatsAppControls; flags: WhatsAppControls; effective: WhatsAppControls; error?: string };

/** One card per message: what it says (sample numbers), who gets it and when. */
const MESSAGES: Array<{ id: WhatsAppControlId; title: string; who: string; sample: string }> = [
  { id: 'receiptCoins', title: 'الكوينز في رسالة ما بعد الخدمة', who: 'للعميل اللي دفع، في آخر رسالة الفاتورة',
    sample: buildSaleReceiptCoinsText({ coinsEarned: 40, balance: 170 }) ?? '' },
  { id: 'friendFirstVisit', title: 'صاحبك جه بكودك', who: 'لصاحب الكود، لما صاحبه يدفع أول زيارة',
    sample: buildMomentMessage({ friendFirstVisit: { coins: 25, gems: 1 }, balance: { coins: 195, gems: 1 } }) ?? '' },
  { id: 'friendCameBack', title: 'صاحبك رجع تاني', who: 'لصاحب الكود، لما صاحبه يرجع زيارة تانية',
    sample: buildMomentMessage({ friendCameBack: { coins: 15 }, balance: { coins: 210, gems: null } }) ?? '' },
  { id: 'milestone', title: 'إنجاز الشبكة', who: 'لصاحب الكود، لما شبكته توصل 5 أو 10 أو 25 أو 50 شخص',
    sample: buildMomentMessage({ milestones: [{ size: 10, coins: 0, gems: 1, titleAr: 'صانع شبكة' }], balance: { coins: 420, gems: 10 } }) ?? '' },
  { id: 'tierUp', title: 'مستوى جديد', who: 'لأي عميل مستواه يطلع، في نفس الرسالة اللي طلّعته',
    sample: buildMomentMessage({ newTierName: 'Silver' }) ?? '' },
];

export default function CutClubWhatsAppPage() {
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<WhatsAppControlId | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetch('/api/admin/cut-club/whatsapp', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: View) => (d.ok ? setView(d) : setError(d.error || 'مقدرناش نقرا مفاتيح الرسايل')))
      .catch(() => setError('مشكلة في الاتصال'))
      .finally(() => setLoading(false));
  }, []);

  const toggle = async (id: WhatsAppControlId, on: boolean) => {
    setSaving(id); setError('');
    try {
      const res = await fetch('/api/admin/cut-club/whatsapp', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [id]: on }) });
      const d: View = await res.json();
      if (d.ok) setView(d); else setError(d.error || 'مقدرناش نحفظ');
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(null); }
  };

  return (
    <div className="space-y-6" dir="rtl">
      <PageHeader icon={MessageCircle} title="رسايل الواتساب" gradient="from-success-soft to-primary-soft"
        description="كل رسالة من CUT CLUB ليها مفتاح. اقفلها من هنا وهي تقف فورًا، وافتحها ترجع." />
      <div className="px-3 sm:px-6 space-y-4">
        {error && <p className="text-danger flex items-center gap-2" role="alert"><AlertCircle className="w-4 h-4" />{error}</p>}
        {loading && <Loader2 className="w-6 h-6 animate-spin" aria-label="جاري التحميل" />}
        {view && MESSAGES.map((m) => {
          const on = view.switches[m.id];
          const blocked = !view.flags[m.id];
          return (
            <section key={m.id} data-testid={`wa-${m.id}`} className="rounded-xl border border-border bg-card p-4 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <h2 className="text-lg font-bold text-foreground">{m.title}</h2>
                  <p className="text-sm text-muted-foreground">{m.who}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`text-sm font-semibold ${view.effective[m.id] ? 'text-success' : 'text-muted-foreground'}`}>
                    {view.effective[m.id] ? 'شغّالة' : 'مقفولة'}
                  </span>
                  <Switch checked={on} disabled={saving !== null} aria-label={`${m.title}: ${on ? 'اقفل' : 'افتح'}`}
                    data-testid={`wa-switch-${m.id}`} onCheckedChange={(v) => toggle(m.id, v)} />
                </div>
              </div>
              <pre className="whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 text-sm leading-7 text-foreground font-sans">{m.sample}</pre>
              {blocked && on && (
                <p className="text-xs text-warning" data-testid={`wa-blocked-${m.id}`}>مفتاح السيرفر للرسالة دي مقفول، فمش هتروح حتى لو المفتاح هنا مفتوح.</p>
              )}
            </section>
          );
        })}
        {view && (
          <p className="text-xs text-muted-foreground">
            الأرقام في الأمثلة تجريبية، والرسالة الحقيقية بتاخد أرقام العميل نفسه. تقدر تعدّل الكلام اللي حوالين الرسالة من{' '}
            <a className="underline" href="/admin/whatsapp">قوالب الواتساب</a>.
          </p>
        )}
      </div>
    </div>
  );
}
