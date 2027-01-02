import { describe, it, expect, vi, beforeEach } from 'vitest';

// Owner report 2027-01-02: «إنشاء دور» from Ahmed's column said no 45-minute window
// while the board showed him free. His own time for Haircut & Beard is 60 minutes, the
// engine planned 60-minute slots, and the planner threw them all away because it only
// kept slots equal to the catalog time (45).

const listAvailableBookingSlots = vi.fn();
const simulateQueueInsertion = vi.fn();

vi.mock('@/lib/db', () => ({
  getPool: async () => ({
    request: () => ({ query: async () => ({ recordset: [{ EmpName: 'احمد' }] }) }),
  }),
}));
vi.mock('@/lib/servicePlan', () => ({
  ServicePlanError: class extends Error { code = 'X'; },
  calculateServicePlanDuration: async () => ({ totalDurationMinutes: 45, totalPrice: 250 }),
}));
vi.mock('@/lib/bookingAvailabilityEngine', () => ({
  listAvailableBookingSlots: (...a: unknown[]) => listAvailableBookingSlots(...a),
}));
vi.mock('@/lib/operationsQueueTimeline', () => ({
  simulateQueueInsertion: (...a: unknown[]) => simulateQueueInsertion(...a),
}));

import { planQueueForBarber, explainNoQueueSlot } from '@/lib/operationsQueuePlanCore';

const NOW = '2027-01-02T16:05:00.000Z';

function slot(startAt: string, minutes: number, available = true) {
  const end = new Date(new Date(startAt).getTime() + minutes * 60000).toISOString();
  return { startAt, endAt: end, durationMinutes: minutes, label: startAt, available };
}

beforeEach(() => {
  listAvailableBookingSlots.mockReset();
  simulateQueueInsertion.mockReset();
  simulateQueueInsertion.mockResolvedValue({ ok: true, peopleBefore: 0 });
});

describe('planQueueForBarber uses the barber own service time', () => {
  it('offers the 60-minute slots when the catalog says 45', async () => {
    const free = [slot('2027-01-02T16:15:00.000Z', 60), slot('2027-01-02T16:30:00.000Z', 60)];
    listAvailableBookingSlots.mockResolvedValue({
      durationMinutes: 60, availableSlots: free, slots: free, reasonCode: null,
    });
    const r = await planQueueForBarber({
      empId: 18, serviceIds: [20], date: '2027-01-02', requestedFrom: NOW, branchId: 3,
    });
    expect(r.available).toBe(true);
    expect(r.expectedStartAt).toBe('2027-01-02T16:15:00.000Z');
    expect(r.expectedEndAt).toBe('2027-01-02T17:15:00.000Z');
    expect(r.totalDurationMinutes).toBe(60);
    expect(r.totalPrice).toBe(250);
  });

  it('reads the barber day at the branch the board uses', async () => {
    listAvailableBookingSlots.mockResolvedValue({
      durationMinutes: 45, availableSlots: [slot('2027-01-02T18:00:00.000Z', 45)], slots: [], reasonCode: null,
    });
    await planQueueForBarber({ empId: 12, serviceIds: [20], date: '2027-01-02', requestedFrom: NOW, branchId: 3 });
    expect(listAvailableBookingSlots).toHaveBeenCalledWith(
      expect.objectContaining({ branchId: 3, branchEligibilityVerified: true, source: 'operations' }),
    );
    expect(simulateQueueInsertion).toHaveBeenCalledWith(expect.objectContaining({ branchId: 3 }));
  });

  it('says plainly why when there is no time', async () => {
    listAvailableBookingSlots.mockResolvedValue({
      durationMinutes: 60, availableSlots: [], slots: [], reasonCode: 'EMPLOYEE_OFF_DAY',
    });
    const r = await planQueueForBarber({ empId: 18, serviceIds: [20], date: '2027-01-02', requestedFrom: NOW, branchId: 3 });
    expect(r.available).toBe(false);
    expect(r.message).toBe('احمد النهارده إجازة أو مش في الفرع ده');
    expect(r.totalDurationMinutes).toBe(60);
  });
});

describe('explainNoQueueSlot', () => {
  const base = { empName: 'احمد', durationMinutes: 60, reasonCode: null, requestedFromMs: new Date(NOW).getTime() };
  it('absent', () => {
    expect(explainNoQueueSlot({ ...base, reasonCode: 'EMPLOYEE_ABSENT', slots: [] })).toBe('احمد مسجّل غياب النهارده');
  });
  it('day over', () => {
    expect(explainNoQueueSlot({ ...base, slots: [slot('2027-01-02T10:00:00.000Z', 60, false)] }))
      .toBe('مفيش وقت كفاية مع احمد قبل آخر مواعيد النهارده (الخدمة 60 دقيقة)');
  });
  it('fully busy', () => {
    expect(explainNoQueueSlot({ ...base, slots: [slot('2027-01-02T18:00:00.000Z', 60, false)] }))
      .toBe('جدول احمد مليان لحد آخر مواعيد النهارده، مفيش 60 دقيقة فاضية ورا بعض');
  });
});
