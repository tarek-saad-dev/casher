import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {businessDateTimeToEpochMs} from '@/lib/booking/domain/BusinessDate';
import {readStoredArrivalInterval} from '@/lib/booking/arrivalDuration';

const fake=vi.hoisted(()=>({pool:vi.fn(),manage:vi.fn(),outer:vi.fn(),inner:vi.fn(),begin:vi.fn(),commit:vi.fn(),rollback:vi.fn(),writes:[] as Array<{sql:string,values:Record<string,unknown>}>}));
vi.mock('@/lib/db',()=>({getPool:fake.pool,sql:{Int:'int',NVarChar:'nvarchar',UniqueIdentifier:'uuid',Date:'date',VarChar:'varchar',DateTime2:'datetime2',ISOLATION_LEVEL:{SERIALIZABLE:4}}}));
vi.mock('@/lib/branch/context',()=>({requireBranchOperationAccess:async()=>({tenantId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',userId:7,branchId:3}),isActiveBranchContext:()=>true}));
vi.mock('@/lib/branch/opsWriteBranch',()=>({userCanManageOpsBranchRecord:fake.manage}));
vi.mock('@/lib/branch/bookingQueueOwnership',()=>({bookingQueueNotFoundResponse:()=>new Response(null,{status:404})}));
vi.mock('@/lib/queueEstimateEngine',()=>({buildQueueIntervals:async()=>[],buildBookingIntervals:async()=>[],getDefaultDuration:async()=>999,findFirstFreeSlot:()=>{throw Error('unexpected estimate fallback');}}));
vi.mock('@/lib/booking/AvailabilityMutationNotifier',()=>({AvailabilityMutationNotifier:{queueOccupancyChanged:async()=>{},bookingOccupancyChanged:async()=>{}}}));
import {POST} from '@/app/api/operations/bookings/[id]/arrive/route';

const day='2026-12-31';
const clock=(v:string)=>new Date('1970-01-01T'+v+':00Z');
const abs=(v:string,offset:0|1=0)=>new Date(businessDateTimeToEpochMs({businessDate:day,clockTimeHhmm:v,calendarDayOffset:offset}));
const booking=()=>({BookingID:12,BranchID:3,ClientID:5,AssignedEmpID:9,BookingDate:new Date(day+'T00:00:00Z'),PublicWorkDate:new Date(day+'T00:00:00Z'),StartTime:clock('11:00'),EndTime:clock('12:00'),PublicDayOffset:0,AbsoluteStartUtc:abs('11:00'),AbsoluteEndUtc:abs('12:00'),Status:'confirmed',BookingNotes:null});
const call=()=>POST(new NextRequest('https://fixture.example/api/operations/bookings/12/arrive',{method:'POST',body:'{}'}),{params:Promise.resolve({id:'12'})});
const result=(...recordset:unknown[])=>({recordset});
function request(handler:typeof fake.inner){
 const values:Record<string,unknown>={};
 const r={input:(name:string,_type:unknown,value:unknown)=>{values[name]=value;return r;},query:async(sql:string)=>handler(sql,values)};
 return r;
}
describe('arrival head duration is exact canonical persisted evidence',()=>{
 beforeEach(()=>{
  fake.writes.length=0;fake.begin.mockReset().mockResolvedValue(undefined);fake.commit.mockReset().mockResolvedValue(undefined);fake.rollback.mockReset().mockResolvedValue(undefined);fake.manage.mockReset().mockResolvedValue(true);
  fake.pool.mockReset().mockResolvedValue({request:()=>request(fake.outer),transaction:()=>({request:()=>request(fake.inner),begin:fake.begin,commit:fake.commit,rollback:fake.rollback})});
  fake.outer.mockReset().mockImplementation(async(q:string)=>{
   if(q.includes('COL_LENGTH')&&q.includes('PublicDayOffset'))return result({Ready:1});
   if(q.includes('FROM [dbo].[Bookings] b'))return result(booking());
   if(q.includes('FROM [dbo].[QueueTickets]'))return result();
   if(q.includes('QueueBookingSettings'))return result({QueuePrefix:'A',QueueStartNumber:1});
   return result();
  });
  fake.inner.mockReset().mockImplementation(async(q:string,v:Record<string,unknown>)=>{
   if(q.includes('FROM dbo.Bookings b WITH'))return result(booking());
   if(q.includes('SELECT TOP 1 QueueTicketID'))return result();
   if(q.includes('MAX(TicketNumber)'))return result({NextNum:1});
   if(q.includes('INFORMATION_SCHEMA.COLUMNS'))return result(...['EstimatedStartTime','EstimatedWaitMinutes','WaitingCountAtCreation','BranchID','DurationMinutes'].map(COLUMN_NAME=>({COLUMN_NAME})));
   if(q.includes('SELECT COUNT(*) AS cnt'))return result({cnt:0});
   if(q.includes('INSERT INTO [dbo].[QueueTickets]')){fake.writes.push({sql:q,values:v});return result({QueueTicketID:71});}
   if(q.includes('UPDATE [dbo].[Bookings]'))return result();
   throw Error('unexpected fixture SQL');
  });
 });
 it('validates exact minute, canonical branch-day clock and overnight start; rejects malformed or absent duration',()=>{
  expect(readStoredArrivalInterval(booking())?.durationMinutes).toBe(60);
  expect(readStoredArrivalInterval({...booking(),StartTime:clock('23:30'),EndTime:clock('00:30'),AbsoluteStartUtc:abs('23:30'),AbsoluteEndUtc:abs('00:30',1)})?.durationMinutes).toBe(60);
  expect(readStoredArrivalInterval({...booking(),StartTime:clock('00:30'),EndTime:clock('01:00'),PublicDayOffset:1,AbsoluteStartUtc:abs('00:30',1),AbsoluteEndUtc:abs('01:00',1)})?.durationMinutes).toBe(30);
  for(const bad of [{AbsoluteEndUtc:null},{AbsoluteEndUtc:abs('10:59')},{AbsoluteEndUtc:new Date(abs('12:00').getTime()+1000)},{PublicDayOffset:1},{EndTime:clock('11:59')},{PublicWorkDate:null}]){
   expect(readStoredArrivalInterval({...booking(),...bad})).toBeNull();
  }
 });
 it('persists the locked canonical duration in linked head, checks tenant/branch and retry before insert',async()=>{
  expect((await call()).status).toBe(201);expect(fake.writes).toHaveLength(1);
  expect(fake.writes[0].sql).toContain('DurationMinutes');expect(fake.writes[0].values).toMatchObject({durationMinutes:60,bookingId:12,branchId:3,clientId:5,empId:9});
  const lock=fake.inner.mock.calls.find(([q])=>q.includes('FROM dbo.Bookings b WITH'));
  expect(lock?.[0]).toContain('l.TenantId=@tenantId');expect(lock?.[1]).toMatchObject({bid:12,branchId:3,tenantId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'});
  expect(fake.commit).toHaveBeenCalledTimes(1);
  fake.inner.mockImplementation(async(q:string)=>{
   if(q.includes('FROM dbo.Bookings b WITH'))return result(booking());
   if(q.includes('SELECT TOP 1 QueueTicketID'))return result({QueueTicketID:71});
   throw Error('unexpected write after duplicate');
  });
  expect((await call()).status).toBe(409);expect(fake.writes).toHaveLength(1);expect(fake.rollback).toHaveBeenCalledTimes(1);
 });
 it('refuses changed interval or missing scoped booking before any ticket insert',async()=>{
  for(const rows of [result(),result({...booking(),AbsoluteEndUtc:abs('12:30')})]){
   fake.inner.mockImplementation(async(q:string)=>{if(q.includes('FROM dbo.Bookings b WITH'))return rows;throw Error('unexpected write');});
   expect((await call()).status).toBe(409);
  }
  expect(fake.writes).toHaveLength(0);expect(fake.commit).not.toHaveBeenCalled();
 });
 it('preserves unknown legacy duration as NULL, not default or rounded estimate',async()=>{
  const unknown={...booking(),AbsoluteStartUtc:null,AbsoluteEndUtc:null,PublicDayOffset:null,PublicWorkDate:null};
  const outer=fake.outer.getMockImplementation()!,inner=fake.inner.getMockImplementation()!;
  fake.outer.mockImplementation(async(q:string,v:Record<string,unknown>)=>q.includes('FROM [dbo].[Bookings] b')?result(unknown):outer(q,v));
  fake.inner.mockImplementation(async(q:string,v:Record<string,unknown>)=>q.includes('FROM dbo.Bookings b WITH')?result(unknown):inner(q,v));
  expect((await call()).status).toBe(201);expect(fake.writes[0].values.durationMinutes).toBeNull();
 });
});
