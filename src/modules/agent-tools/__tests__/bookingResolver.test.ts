import { describe, expect, it } from 'vitest';
import {
  normalizeName,
  resolveEmployeeForBooking,
  resolveServicesForBooking,
} from '../service/bookingResolver';

type Call = { path: string; method: string };

function ctxReturning(data: unknown, calls: Call[] = []) {
  return {
    call: async (req: Call) => {
      calls.push(req);
      return { status: 200, data };
    },
  } as never;
}

const employees = [
  { EmpID: 12, EmpName: 'زياد' },
  { EmpID: 7, EmpName: 'أحمد' },
];
const services = {
  services: [
    { ProID: 16, ProName: 'Onix Argan Long Hair Protein', ProNameAr: 'بروتين شعر طويل' },
    { ProID: 9, ProName: 'Hair Cut', ProNameAr: 'حلاقة' },
  ],
};

describe('normalizeName', () => {
  it('folds alef forms, taa marbuta, tatweel and spacing', () => {
    expect(normalizeName('  أحـمد ')).toBe(normalizeName('احمد'));
    expect(normalizeName('حلاقة')).toBe(normalizeName('حلاقه'));
  });
});

describe('resolveEmployeeForBooking', () => {
  it('keeps an empId it was given and calls nothing', async () => {
    const calls: Call[] = [];
    const out = await resolveEmployeeForBooking(
      { empId: '12', empName: 'أي اسم' },
      ctxReturning(employees, calls),
    );
    expect(out.empId).toBe('12');
    expect(calls).toHaveLength(0);
  });

  it('turns a barber name into the empId', async () => {
    const out = await resolveEmployeeForBooking({ empName: 'زياد' }, ctxReturning(employees));
    expect(out.empId).toBe('12');
  });

  it('refuses an unknown name instead of picking a barber', async () => {
    await expect(
      resolveEmployeeForBooking({ empName: 'محمود' }, ctxReturning(employees)),
    ).rejects.toThrow(/لا يوجد حلاق/);
  });

  it('refuses when two barbers share the name', async () => {
    const twins = [...employees, { EmpID: 21, EmpName: 'زياد' }];
    await expect(
      resolveEmployeeForBooking({ empName: 'زياد' }, ctxReturning(twins)),
    ).rejects.toThrow(/أكثر من حلاق/);
  });
});

describe('resolveServicesForBooking', () => {
  it('turns service names into ids in the order given', async () => {
    const out = await resolveServicesForBooking(
      { serviceNames: 'بروتين شعر طويل, حلاقة' },
      ctxReturning(services),
    );
    expect(out.serviceIds).toBe('16,9');
  });

  it('matches the English catalog name too', async () => {
    const out = await resolveServicesForBooking(
      { serviceNames: 'Hair Cut' },
      ctxReturning(services),
    );
    expect(out.serviceIds).toBe('9');
  });

  it('leaves ids alone and calls nothing', async () => {
    const calls: Call[] = [];
    const out = await resolveServicesForBooking(
      { serviceIds: '16,9' },
      ctxReturning(services, calls),
    );
    expect(out.serviceIds).toBe('16,9');
    expect(calls).toHaveLength(0);
  });

  it('refuses an unknown service name', async () => {
    await expect(
      resolveServicesForBooking({ serviceNames: 'مساج' }, ctxReturning(services)),
    ).rejects.toThrow(/لا توجد خدمة/);
  });
});
