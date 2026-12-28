/**
 * «اكتب اللي حصل»: reads one short Egyptian Arabic sentence and turns it into
 * the same action and fields the buttons would give. Runs in the browser, no
 * outside service. It only fills the form: the cashier still sees the form,
 * then the review, then confirms.
 */
import type { OutReason } from '@/lib/appointments/appointmentCommands';
import { EMPTY_FORM, type PanelAction, type PanelForm, type PanelPlan } from '@/lib/appointments/appointmentsPanelModel';

export type SentenceMember = { empId: number; empName: string | null; plan: PanelPlan | null };

export type SentenceResult =
  | { ok: true; kind: 'employee'; empId: number; action: PanelAction; form: PanelForm }
  | { ok: true; kind: 'branch'; closed: boolean; open: string; close: string }
  | { ok: false; errorAr: string };

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function normalizeAr(s: string): string {
  return s
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[ًٌٍَُِّْـ]/g, '')
    .replace(/[،,.!?؟]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findMember(text: string, team: SentenceMember[]): SentenceMember | 'many' | null {
  const words = new Set(text.split(' '));
  const hits = team.filter((m) => {
    const name = normalizeAr(m.empName ?? '');
    if (!name) return false;
    if (text.includes(name)) return true;
    const first = name.split(' ')[0];
    return first.length >= 2 && words.has(first);
  });
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    // A full name beats a shared first name.
    const full = hits.filter((m) => text.includes(normalizeAr(m.empName ?? '')));
    return full.length === 1 ? full[0] : 'many';
  }
  return null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * One time from words like «2», «2:30», «2 ونص», «10 بالليل», «11 الصبح».
 * A bare 1-11 means afternoon or evening: the salon works from noon.
 * 1-3 with «بالليل» is after midnight.
 */
function parseTimeAt(text: string, from = 0): { hhmm: string; index: number } | null {
  const re = /(\d{1,2})(?:[:.](\d{2}))?(\s*و\s*(نص|ربع))?(\s*(الا|إلا)\s*ربع)?(\s*(ص|صباحا|الصبح|م|مساء|الضهر|الظهر|العصر|المغرب|بالليل|بليل))?/g;
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let h = Number(m[1]);
    if (h > 24) continue;
    let min = m[2] ? Number(m[2]) : m[4] === 'نص' ? 30 : m[4] === 'ربع' ? 15 : 0;
    if (min > 59) continue;
    if (m[6]) {
      h = h - 1;
      min = 45;
    }
    const marker = m[8] ?? '';
    const am = /^(ص|صباحا|الصبح)$/.test(marker);
    const night = /^(بالليل|بليل)$/.test(marker);
    if (h === 24) h = 0;
    else if (am) h = h === 12 ? 0 : h;
    else if (night && (h === 12 || h <= 3)) h = h === 12 ? 0 : h;
    else if (h >= 1 && h <= 11) h += 12;
    return { hhmm: `${pad(h)}:${pad(min)}`, index: m.index + m[0].length };
  }
  return null;
}

function parseRange(text: string): { start: string; end: string } | null {
  const a = parseTimeAt(text);
  if (!a) return null;
  const b = parseTimeAt(text, a.index);
  if (!b) return null;
  return { start: a.hhmm, end: b.hhmm };
}

/** «ساعه», «ساعتين», «نص ساعه», «ساعه ونص», «3 ساعات» → minutes. */
function parseDuration(text: string): number | null {
  if (/نص\s*ساعه/.test(text)) return 30;
  if (/ربع\s*ساعه/.test(text)) return 15;
  if (/ساعتين\s*ونص/.test(text)) return 150;
  if (/ساعتين/.test(text)) return 120;
  if (/ساعه\s*ونص/.test(text)) return 90;
  const n = text.match(/(\d{1,2})\s*(ساعات|ساعه)/);
  if (n) return Number(n[1]) * 60;
  const mins = text.match(/(\d{1,3})\s*(دقيقه|دقايق|دقيقة)/);
  if (mins) return Number(mins[1]);
  if (/ساعه/.test(text)) return 60;
  return null;
}

function shift(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(':').map(Number);
  const t = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

function outReason(text: string): OutReason {
  if (/(تعبان|عيان|مريض|تعب)/.test(text)) return 'sick';
  if (/اجاز/.test(text)) return 'leave';
  return 'absence';
}

export function parseAppointmentSentence(raw: string, team: SentenceMember[]): SentenceResult {
  const text = normalizeAr(raw);
  if (!text) return { ok: false, errorAr: 'اكتب اللي حصل الأول' };

  // The branch itself.
  if (/(الفرع|المحل)/.test(text) && !findMember(text, team)) {
    if (/(مقفول|هيقفل اليوم|قافل|اجازه)/.test(text) && !parseTimeAt(text)) {
      return { ok: true, kind: 'branch', closed: true, open: '', close: '' };
    }
    const r = parseRange(text);
    if (r) return { ok: true, kind: 'branch', closed: false, open: r.start, close: r.end };
    return { ok: false, errorAr: 'قول الفرع مقفول، أو هيفتح وهيقفل امتى' };
  }

  const found = findMember(text, team);
  if (found === 'many') return { ok: false, errorAr: 'في أكتر من حلاق بالاسم ده، اكتب الاسم كامل' };
  if (!found) return { ok: false, errorAr: 'مش لاقي الحلاق ده في فريق النهارده' };
  const member = found;
  const form: PanelForm = { ...EMPTY_FORM };
  const firstStart = member.plan?.windows[0]?.start ?? null;
  const lastEnd = member.plan?.windows[member.plan.windows.length - 1]?.end ?? null;

  if (/(ساب الشغل|سايب الشغل|مشي خالص|اخر يوم)/.test(text)) {
    return { ok: true, kind: 'employee', empId: member.empId, action: 'last_day', form };
  }
  if (/(فرع تاني|الفرع التاني|هيروح فرع|منقول|هينقل|نقل)/.test(text)) {
    return { ok: true, kind: 'employee', empId: member.empId, action: 'transfer', form };
  }
  if (/(جاي يوم اجازت|هيشتغل زياده|جاي زياده|هينزل يوم|هيشتغل يوم اجازت|ساعات زياده)/.test(text)) {
    const r = parseRange(text);
    if (r) return { ok: true, kind: 'employee', empId: member.empId, action: 'extra_work', form: { ...form, useOwnHours: false, start: r.start, end: r.end } };
    return { ok: true, kind: 'employee', empId: member.empId, action: 'extra_work', form: { ...form, useOwnHours: true } };
  }
  if (/(مش جاي|مش هيجي|غايب|غياب|مش هينزل|اجازه|تعبان|عيان)/.test(text)) {
    return { ok: true, kind: 'employee', empId: member.empId, action: 'mark_out', form: { ...form, reason: outReason(text) } };
  }
  if (/(بريك|استراحه|هيفصل|هيقفل من|فتره)/.test(text)) {
    const r = parseRange(text);
    if (r) return { ok: true, kind: 'employee', empId: member.empId, action: 'block_time', form: { ...form, start: r.start, end: r.end } };
    const t = parseTimeAt(text);
    const d = parseDuration(text);
    if (t && d) return { ok: true, kind: 'employee', empId: member.empId, action: 'block_time', form: { ...form, start: t.hhmm, end: shift(t.hhmm, d) } };
    return { ok: true, kind: 'employee', empId: member.empId, action: 'block_time', form };
  }
  if (/(هيتاخر|متاخر|هيجي متاخر|هيوصل|هيجي الساعه|هيبدا)/.test(text)) {
    const t = parseTimeAt(text);
    if (t) return { ok: true, kind: 'employee', empId: member.empId, action: 'late_start', form: { ...form, start: t.hhmm } };
    const d = parseDuration(text);
    if (d && firstStart) return { ok: true, kind: 'employee', empId: member.empId, action: 'late_start', form: { ...form, start: shift(firstStart, d) } };
    return { ok: true, kind: 'employee', empId: member.empId, action: 'late_start', form };
  }
  if (/(هيمشي|يمشي|همشي|هيخلص بدري|هيروح بدري)/.test(text)) {
    const t = parseTimeAt(text);
    if (t) return { ok: true, kind: 'employee', empId: member.empId, action: 'early_leave', form: { ...form, end: t.hhmm } };
    const d = parseDuration(text);
    if (d && lastEnd) return { ok: true, kind: 'employee', empId: member.empId, action: 'early_leave', form: { ...form, end: shift(lastEnd, -d) } };
    return { ok: true, kind: 'employee', empId: member.empId, action: 'early_leave', form };
  }
  if (/(هيشتغل|شغال|ساعاته)/.test(text)) {
    const r = parseRange(text);
    if (r) return { ok: true, kind: 'employee', empId: member.empId, action: 'set_day_hours', form: { ...form, start: r.start, end: r.end } };
  }
  return { ok: false, errorAr: 'مش فاهم المطلوب، اختار الحلاق من القايمة' };
}
