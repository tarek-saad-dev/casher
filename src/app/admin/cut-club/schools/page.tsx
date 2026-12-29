'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, GraduationCap, Loader2 } from 'lucide-react';
import PageHeader from '@/components/cut-club/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type Kind = 'SCHOOL' | 'UNIVERSITY';
type Step = [number, number];
type Config = {
  kinds: Record<Kind, { levels: Step[]; capEgp: number }>;
  services: { proId: number; floorPrice: number }[];
  activeDays: number; minMembersToOpen: number; verificationsPerUserPerDay: number; academicYearEnds: string; levelUpGems: number;
  crew: { maxMembers: number; percentPerMember: number; minMembersToOpen: number; milestones: number[] };
};
type School = {
  id: number; kind: Kind; name: string; aliases: string; status: string; mergedIntoId: number | null;
  verified: number; pending: number; active: number; percent: number; level: number; uses30: number; given30: number; givenAll: number;
};
type View = {
  ok: boolean; enabled: boolean; config: Config; services: { id: number; nameAr: string; price: number | null }[];
  serviceRules: { proId: number; floorPrice: number; name: string }[]; schools: School[];
  cashierChecks: { userId: number | null; name: string; last7Days: number; last24h: number }[]; error?: string;
};

const fmt = (n: number) => new Intl.NumberFormat('ar-EG-u-nu-latn').format(n);
const kindAr: Record<Kind, string> = { SCHOOL: 'مدرسة', UNIVERSITY: 'جروب جامعة' };
const statusAr: Record<string, string> = { PENDING: 'جديدة', ACTIVE: 'متراجعة', DISABLED: 'مقفولة', MERGED: 'اتدمجت' };
const stepsText = (s: Step[]) => s.map(([m, p]) => `${m}:${p}`).join(' ، ');
function parseSteps(text: string): Step[] | null {
  const out: Step[] = [];
  for (const part of text.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)\s*[:=]\s*(\d+)%?$/);
    if (!m) return null;
    out.push([Number(m[1]), Number(m[2])]);
  }
  return out.length ? out : null;
}

export default function CutClubSchoolsAdminPage() {
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [levelsText, setLevelsText] = useState<Record<Kind, string>>({ SCHOOL: '', UNIVERSITY: '' });
  const [edit, setEdit] = useState<{ id: number; name: string; aliases: string } | null>(null);
  const [merge, setMerge] = useState<{ id: number; intoId: number | '' } | null>(null);

  const load = async () => {
    setLoading(true); setError('');
    try {
      const res = await fetch('/api/admin/cut-club/schools', { cache: 'no-store' });
      const data = (await res.json()) as View;
      if (!data.ok) { setError(data.error || 'مقدرناش نقرا المدارس'); return; }
      setView(data); setCfg(data.config);
      setLevelsText({ SCHOOL: stepsText(data.config.kinds.SCHOOL.levels), UNIVERSITY: stepsText(data.config.kinds.UNIVERSITY.levels) });
    } catch { setError('مشكلة في الاتصال'); } finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  const act = async (id: number, body: Record<string, unknown>) => {
    setSaving(true); setError('');
    try {
      const res = await fetch(`/api/admin/cut-club/schools/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!data.ok) setError(data.error || 'مقدرناش نحفظ'); else { setEdit(null); setMerge(null); await load(); }
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(false); }
  };

  const saveSettings = async () => {
    if (!cfg) return;
    const s = parseSteps(levelsText.SCHOOL), u = parseSteps(levelsText.UNIVERSITY);
    if (!s || !u) { setError('اكتب المستويات كده: 5:5 ، 10:10 (عدد الأعضاء:النسبة)'); return; }
    setSaving(true); setError('');
    try {
      const body = { ...cfg, kinds: { SCHOOL: { ...cfg.kinds.SCHOOL, levels: s }, UNIVERSITY: { ...cfg.kinds.UNIVERSITY, levels: u } } };
      const res = await fetch('/api/admin/cut-club/schools/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!data.ok) setError(data.error || 'مقدرناش نحفظ الإعدادات'); else await load();
    } catch { setError('مشكلة في الاتصال'); } finally { setSaving(false); }
  };

  const serviceName = (id: number) => view?.services.find((s) => s.id === id)?.nameAr ?? `خدمة ${id}`;
  const servicePrice = (id: number) => view?.services.find((s) => s.id === id)?.price ?? null;

  return (
    <div className="space-y-6" dir="rtl">
      <PageHeader icon={GraduationCap} title="المدارس والجامعات"
        description="الطالب بيضيف مدرسته، الكاشير بيشوف الكارنيه، وخصم المدرسة بيكبر مع كل عضو نشط" gradient="from-brand-soft to-primary-soft" />

      {error && <p className="text-danger flex items-center gap-2 px-3 sm:px-6" role="alert"><AlertCircle className="w-4 h-4" />{error}</p>}
      {loading && <Loader2 className="w-6 h-6 animate-spin mx-6" aria-label="جاري التحميل" />}
      {view && (
        <div className="space-y-6 px-3 sm:px-6">
          <p className={view.enabled ? 'text-success' : 'text-muted-foreground'} data-testid="schools-switch">
            {view.enabled ? 'المدارس والجامعات شغالة للعملاء وفي الكاشير.' : 'المدارس والجامعات لسه مقفولة. تقدر تظبط الإعدادات من هنا قبل ما تتفتح.'}
          </p>

          <section className="rounded-xl border border-border p-4 space-y-3" data-testid="schools-list">
            <h2 className="font-semibold">المدارس ({fmt(view.schools.filter((s) => s.status !== 'MERGED').length)})</h2>
            <p className="text-xs text-muted-foreground">النشط = اتأكد كارنيهه السنة دي وزار في آخر {fmt(view.config.activeDays)} يوم. المدرسة الجديدة بتشتغل عادي، وتقدر تقفلها أو تدمجها في اسمها الصح.</p>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-muted-foreground text-right">
                  <th className="p-2">الاسم</th><th className="p-2">النوع</th><th className="p-2">الحالة</th><th className="p-2">نشط / متأكد / مستني</th>
                  <th className="p-2">الخصم</th><th className="p-2">اتدّى في 30 يوم</th><th className="p-2"></th>
                </tr></thead>
                <tbody>
                  {view.schools.filter((s) => s.status !== 'MERGED').map((s) => (
                    <tr key={s.id} className="border-t border-border align-top" data-testid="school-row">
                      <td className="p-2">{s.name}{s.aliases && <div className="text-[11px] text-muted-foreground">{s.aliases}</div>}</td>
                      <td className="p-2">{kindAr[s.kind]}</td>
                      <td className="p-2">{statusAr[s.status] ?? s.status}</td>
                      <td className="p-2 tabular-nums">{fmt(s.active)} / {fmt(s.verified)} / {fmt(s.pending)}</td>
                      <td className="p-2 tabular-nums">{fmt(s.percent)}%</td>
                      <td className="p-2 tabular-nums">{fmt(s.given30)} ج ({fmt(s.uses30)} زيارة)</td>
                      <td className="p-2 space-x-1 space-x-reverse whitespace-nowrap">
                        {s.status !== 'ACTIVE' && <Button size="sm" variant="outline" disabled={saving} onClick={() => act(s.id, { action: s.status === 'DISABLED' ? 'reopen' : 'approve' })}>{s.status === 'DISABLED' ? 'افتح' : 'راجعتها'}</Button>}
                        {s.status !== 'DISABLED' && <Button size="sm" variant="outline" disabled={saving} onClick={() => act(s.id, { action: 'disable' })}>اقفل</Button>}
                        <Button size="sm" variant="ghost" disabled={saving} onClick={() => setEdit({ id: s.id, name: s.name, aliases: s.aliases })}>تعديل الاسم</Button>
                        <Button size="sm" variant="ghost" disabled={saving} onClick={() => setMerge({ id: s.id, intoId: '' })}>دمج</Button>
                      </td>
                    </tr>
                  ))}
                  {view.schools.length === 0 && <tr><td className="p-2 text-muted-foreground" colSpan={7}>مفيش مدارس لسه. أول ما طالب يضيف مدرسته هتظهر هنا.</td></tr>}
                </tbody>
              </table>
            </div>
            {edit && (
              <div className="rounded-lg border border-border p-3 grid gap-2 sm:grid-cols-3 items-end">
                <div><Label>الاسم</Label><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
                <div><Label>أسماء تانية (افصل بفاصلة)</Label><Input value={edit.aliases} onChange={(e) => setEdit({ ...edit, aliases: e.target.value })} /></div>
                <div className="flex gap-2"><Button disabled={saving} onClick={() => act(edit.id, { action: 'rename', name: edit.name, aliases: edit.aliases })}>احفظ</Button>
                  <Button variant="ghost" onClick={() => setEdit(null)}>إلغاء</Button></div>
              </div>
            )}
            {merge && (
              <div className="rounded-lg border border-border p-3 flex flex-wrap gap-2 items-end">
                <div className="min-w-60"><Label>ادمجها في</Label>
                  <select className="w-full rounded-md border border-border bg-transparent p-2" value={merge.intoId}
                    onChange={(e) => setMerge({ ...merge, intoId: e.target.value ? Number(e.target.value) : '' })}>
                    <option value="">اختار المدرسة الصح</option>
                    {view.schools.filter((x) => x.id !== merge.id && x.status !== 'MERGED' && x.kind === view.schools.find((y) => y.id === merge.id)?.kind)
                      .map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select></div>
                <Button disabled={saving || !merge.intoId} onClick={() => act(merge.id, { action: 'merge', intoId: merge.intoId })}>ادمج وانقل الطلبة</Button>
                <Button variant="ghost" onClick={() => setMerge(null)}>إلغاء</Button>
              </div>
            )}
          </section>

          {cfg && (
            <section className="rounded-xl border border-border p-4 space-y-4" data-testid="schools-settings">
              <h2 className="font-semibold">الإعدادات</h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {(['SCHOOL', 'UNIVERSITY'] as Kind[]).map((k) => (
                  <div key={k} className="space-y-2 rounded-lg border border-border p-3">
                    <p className="font-semibold">{k === 'SCHOOL' ? 'المدارس (لحد 40%)' : 'جروبات الجامعات (لحد 20%)'}</p>
                    {k === 'SCHOOL' ? (
                      <div><Label>المستويات (عدد الأعضاء:النسبة)</Label>
                        <Input value={levelsText[k]} onChange={(e) => setLevelsText({ ...levelsText, [k]: e.target.value })} /></div>
                    ) : (
                      <div className="grid grid-cols-3 gap-2" data-testid="schools-crew-settings">
                        <div><Label>أقصى عدد في الجروب</Label><Input type="number" min={2} max={20} value={cfg.crew.maxMembers}
                          onChange={(e) => setCfg({ ...cfg, crew: { ...cfg.crew, maxMembers: Number(e.target.value) } })} /></div>
                        <div><Label>خصم كل عضو %</Label><Input type="number" min={1} max={5} value={cfg.crew.percentPerMember}
                          onChange={(e) => setCfg({ ...cfg, crew: { ...cfg.crew, percentPerMember: Number(e.target.value) } })} /></div>
                        <div><Label>الخصم يبدأ من كام عضو</Label><Input type="number" min={1} value={cfg.crew.minMembersToOpen}
                          onChange={(e) => setCfg({ ...cfg, crew: { ...cfg.crew, minMembersToOpen: Number(e.target.value) } })} /></div>
                        <p className="col-span-3 text-xs text-muted-foreground">أقصى خصم للجروب = العدد × خصم العضو، ومش بيعدّي 20%.</p>
                      </div>
                    )}
                    <div><Label>أقصى خصم في الزيارة (جنيه)</Label>
                      <Input type="number" min={1} value={cfg.kinds[k].capEgp}
                        onChange={(e) => setCfg({ ...cfg, kinds: { ...cfg.kinds, [k]: { ...cfg.kinds[k], capEgp: Number(e.target.value) } } })} /></div>
                  </div>
                ))}
              </div>
              <div className="space-y-2">
                <p className="font-semibold">الخدمات اللي عليها الخصم، وأقل سعر تقبله لكل واحدة</p>
                {cfg.services.map((s, i) => (
                  <div key={s.proId} className="flex items-center gap-2">
                    <span className="flex-1">{serviceName(s.proId)} <span className="text-xs text-muted-foreground">(سعرها {fmt(servicePrice(s.proId) ?? 0)})</span></span>
                    <Input type="number" min={0} className="w-28" aria-label="أقل سعر" value={s.floorPrice}
                      onChange={(e) => setCfg({ ...cfg, services: cfg.services.map((x, j) => (j === i ? { ...x, floorPrice: Number(e.target.value) } : x)) })} />
                    <Button variant="ghost" size="sm" onClick={() => setCfg({ ...cfg, services: cfg.services.filter((_, j) => j !== i) })}>شيل</Button>
                  </div>
                ))}
                <select className="w-full rounded-md border border-border bg-transparent p-2" value=""
                  onChange={(e) => { const id = Number(e.target.value); if (id) setCfg({ ...cfg, services: [...cfg.services, { proId: id, floorPrice: Math.round((servicePrice(id) ?? 0) * 0.65) }] }); }}>
                  <option value="">+ ضيف خدمة</option>
                  {view.services.filter((s) => !cfg.services.some((x) => x.proId === s.id)).map((s) => <option key={s.id} value={s.id}>{s.nameAr} ({fmt(s.price ?? 0)})</option>)}
                </select>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div><Label>العضو يفضل نشط كام يوم بعد آخر زيارة</Label><Input type="number" min={7} value={cfg.activeDays} onChange={(e) => setCfg({ ...cfg, activeDays: Number(e.target.value) })} /></div>
                <div><Label>أقل عدد أعضاء يفتح خصم المدرسة</Label><Input type="number" min={1} value={cfg.minMembersToOpen} onChange={(e) => setCfg({ ...cfg, minMembersToOpen: Number(e.target.value) })} /></div>
                <div><Label>أقصى تأكيدات لكل كاشير في اليوم</Label><Input type="number" min={1} value={cfg.verificationsPerUserPerDay} onChange={(e) => setCfg({ ...cfg, verificationsPerUserPerDay: Number(e.target.value) })} /></div>
                <div><Label>آخر السنة الدراسية (شهر-يوم)</Label><Input value={cfg.academicYearEnds} onChange={(e) => setCfg({ ...cfg, academicYearEnds: e.target.value })} /></div>
                <div><Label>جواهر لكل عضو لما المدرسة تطلع مستوى</Label><Input type="number" min={0} max={5} value={cfg.levelUpGems} onChange={(e) => setCfg({ ...cfg, levelUpGems: Number(e.target.value) })} /></div>
              </div>
              <Button disabled={saving} onClick={saveSettings} data-testid="schools-save">احفظ الإعدادات</Button>
            </section>
          )}

          <section className="rounded-xl border border-border p-4 space-y-2" data-testid="schools-cashiers">
            <h2 className="font-semibold">تأكيدات الكاشير (آخر 7 أيام)</h2>
            <p className="text-xs text-muted-foreground">لو كاشير أكد كارنيهات كتير بشكل غريب، راجع معاه.</p>
            {view.cashierChecks.length === 0 ? <p className="text-sm text-muted-foreground">مفيش تأكيدات لسه.</p> : (
              <ul className="text-sm space-y-1">{view.cashierChecks.map((c) => (
                <li key={String(c.userId)}>{c.name || `مستخدم ${c.userId}`}: {fmt(c.last7Days)} في الأسبوع، {fmt(c.last24h)} في آخر 24 ساعة</li>
              ))}</ul>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
