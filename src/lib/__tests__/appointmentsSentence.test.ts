import { describe, expect, it } from 'vitest';
import { parseAppointmentSentence } from '@/lib/appointments/appointmentsSentence';

const team = [
  { empId: 5, empName: 'أحمد سمير', plan: { isWorking: true, windows: [{ start: '12:00', end: '22:00', endDayOffset: 0 as const }], reasonCode: null } },
  { empId: 7, empName: 'كريم عادل', plan: { isWorking: true, windows: [{ start: '13:00', end: '23:00', endDayOffset: 0 as const }], reasonCode: null } },
  { empId: 8, empName: 'أحمد فتحي', plan: null },
];

const p = (s: string) => parseAppointmentSentence(s, team);

describe('appointments sentence', () => {
  it('not coming with a reason', () => {
    expect(p('كريم تعبان ومش جاي النهارده')).toMatchObject({ ok: true, empId: 7, action: 'mark_out', form: { reason: 'sick' } });
    expect(p('كريم غايب')).toMatchObject({ action: 'mark_out', form: { reason: 'absence' } });
    expect(p('كريم واخد اجازة')).toMatchObject({ action: 'mark_out', form: { reason: 'leave' } });
  });

  it('late to a time, or by a duration from his start', () => {
    expect(p('كريم هيتأخر لحد ٢')).toMatchObject({ action: 'late_start', form: { start: '14:00' } });
    expect(p('كريم هيتأخر ساعة ونص')).toMatchObject({ action: 'late_start', form: { start: '14:30' } });
    expect(p('كريم هيجي الساعة 3 الا ربع')).toMatchObject({ action: 'late_start', form: { start: '14:45' } });
  });

  it('leaves early, including after midnight', () => {
    expect(p('كريم هيمشي الساعة 8')).toMatchObject({ action: 'early_leave', form: { end: '20:00' } });
    expect(p('كريم هيمشي بدري ساعتين')).toMatchObject({ action: 'early_leave', form: { end: '21:00' } });
    expect(p('كريم هيمشي 1 بالليل')).toMatchObject({ action: 'early_leave', form: { end: '01:00' } });
  });

  it('break by range or by start and length', () => {
    expect(p('كريم بريك من 4 لـ 5')).toMatchObject({ action: 'block_time', form: { start: '16:00', end: '17:00' } });
    expect(p('كريم بريك الساعة 4 نص ساعة')).toMatchObject({ action: 'block_time', form: { start: '16:00', end: '16:30' } });
  });

  it('extra day, transfer, leaving', () => {
    expect(p('كريم جاي يوم اجازته')).toMatchObject({ action: 'extra_work', form: { useOwnHours: true } });
    expect(p('كريم جاي زيادة من 12 لـ 6')).toMatchObject({ action: 'extra_work', form: { useOwnHours: false, start: '12:00', end: '18:00' } });
    expect(p('كريم هيروح فرع تاني بعد الضهر')).toMatchObject({ action: 'transfer' });
    expect(p('كريم ساب الشغل')).toMatchObject({ action: 'last_day' });
  });

  it('branch day', () => {
    expect(p('الفرع مقفول النهارده')).toMatchObject({ ok: true, kind: 'branch', closed: true });
    expect(p('الفرع هيفتح 2 ويقفل 1 بالليل')).toMatchObject({ kind: 'branch', closed: false, open: '14:00', close: '01:00' });
  });

  it('asks for the full name when two share it, and admits what it cannot read', () => {
    expect(p('أحمد مش جاي')).toMatchObject({ ok: false });
    expect(p('أحمد سمير مش جاي')).toMatchObject({ ok: true, empId: 5 });
    expect(p('مين ده')).toMatchObject({ ok: false });
    expect(p('كريم عامل ايه')).toMatchObject({ ok: false });
  });
});
