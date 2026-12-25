import {describe,expect,it} from 'vitest';
import {appointmentMarketingMonth,previousAppointmentMonth,summarizeMonthlyMarketing,MONTHLY_MARKETING_SQL} from './monthlyMarketingGrowth';

describe('monthly marketing report',()=>{
 it('uses completed branch-local calendar month across year and leap-day boundaries',()=>{
  expect(previousAppointmentMonth(new Date('2026-12-31T22:01:00Z'),'Africa/Cairo')).toMatchObject({from:'2026-12-01',through:'2026-12-31',endExclusive:'2027-01-01'});
  expect(previousAppointmentMonth(new Date('2024-03-01T10:00:00Z'),'Africa/Cairo')).toMatchObject({from:'2024-02-01',through:'2024-02-29',endExclusive:'2024-03-01'});
 });
 it('selects the current or a prior month and rejects future or malformed filters',()=>{
  const now=new Date('2026-12-25T19:00:00Z');
  expect(appointmentMarketingMonth('2026-12',now,'Africa/Cairo')).toMatchObject({from:'2026-12-01',endExclusive:'2027-01-01',currentMonth:'2026-12'});
  expect(appointmentMarketingMonth('2024-02',now,'Africa/Cairo')).toMatchObject({through:'2024-02-29'});
  for(const value of ['','2026-2','2026-13','2027-01']) expect(appointmentMarketingMonth(value,now,'Africa/Cairo')).toBeNull();
 });
 it('keeps direct and unknown distinct and groups only approved campaign values',()=>{
  const report=summarizeMonthlyMarketing([
   {source:'google',medium:'organic',campaign:'gbp_gleem',status:'confirmed',count:3,linked:1},
   {source:'google',medium:'organic',campaign:'gbp_gleem',status:'canceled',count:1,linked:0},
   {source:'direct',medium:'none',campaign:'personal-id',status:'done',count:2,linked:1},
   {source:'unknown-person',medium:'organic',campaign:'unique-id',status:'pending',count:4,linked:0},
   {source:'google',medium:'none',campaign:'gbp_camp_caesar',status:'pending',count:1,linked:0},
  ]);
  expect(report.totals).toEqual({bookings:11,confirmed:3,cancelled:1,completed:2,invoiceLinked:2});
  expect(report.attributed).toBe(6);expect(report.unattributed).toBe(5);
  expect(report.groups).toContainEqual({source:'google',medium:'organic',campaign:'gbp_gleem',bookings:4,confirmed:3,cancelled:1,completed:0,invoiceLinked:1});
  expect(JSON.stringify(report)).not.toMatch(/personal-id|unknown-person|unique-id/);
  expect(report.groups.find(x=>x.source==='direct')?.campaign).toBe('none');
 });
 it('rejects invalid counts and linkage and never includes private booking fields in projection',()=>{
  for(const count of [null,true,-1,1.5,'1e3',Number.MAX_SAFE_INTEGER+1]){
   expect(()=>summarizeMonthlyMarketing([{source:'google',medium:'organic',campaign:'none',status:'confirmed',count,linked:0}])).toThrow();
  }
  expect(()=>summarizeMonthlyMarketing([{source:'direct',medium:'none',campaign:'none',status:'confirmed',count:1,linked:2}])).toThrow();
  expect(MONTHLY_MARKETING_SQL).toContain('ISJSON(b.MarketingAttributionJson)=1');
  expect(MONTHLY_MARKETING_SQL).toContain('l.TenantId=@tenant');
  expect(MONTHLY_MARKETING_SQL).not.toMatch(/ClientID|ClientName|Mobile|landingPath|capturedAt|INSERT|UPDATE|DELETE/i);
 });
});
