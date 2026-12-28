import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from 'mssql';
const fake = vi.hoisted(() => ({ member: vi.fn(), device: vi.fn(), query: vi.fn(), inputs: {} as Record<string,unknown> }));
vi.mock('@/lib/cut-club/memberOtp', () => ({getCutClubSession:fake.member,readCutClubSessionDevice:fake.device}));
vi.mock('@/lib/db', () => {
 class Request {
   input(name:string,_type:unknown,value:unknown){fake.inputs[name]=value;return this;}
   query= fake.query;
 }
 return {getPool:async()=>({request:()=>new Request()}),sql:{Request,Int:'int',UniqueIdentifier:'uuid',NVarChar:(n:number)=>n}};
});
import {bindMemberCancellation,assertInstalledMemberCancellationSchema,assertMemberCancellationAdmission} from '@/lib/booking/memberBookingCancellationGuard';
const member={accountId:'account-1',tenantId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',legacyClientId:7,linkStatus:'ACTIVE'};
const device={accountId:'account-1',phoneNormalized:'201001234567'};
const valid=()=>({BookingID:19,ConvertedInvID:null,ConvertedInvType:null,Source:'online',Notes:null,Status:'confirmed',PublicWorkDate:'2035-01-01',PublicDayOffset:0,AbsoluteStartUtc:'2035-01-01T12:00:00Z',AbsoluteEndUtc:'2035-01-01T12:30:00Z',BookingDate:'2035-01-01',StartTime:'14:00',EndTime:'14:30',PublicCancelledAtUtc:null,HasSameDaySale:0,BranchMappings:1,OwnerCodeCount:1,HasHandoff:0,HasVoucher:0,HasOffer:0,HasAddonTransfer:0,UnsupportedLines:0});
describe('internal member cancellation admission, no endpoint (mock transaction boundary)',()=>{
 beforeEach(()=>{fake.inputs={};fake.query.mockReset();fake.member.mockReset().mockResolvedValue(member);fake.device.mockReset().mockResolvedValue(device);});
 it('binds the active session and verified device without caller identity selectors',async()=>{
   expect(await bindMemberCancellation('opaque')).toMatchObject({accountId:member.accountId,tenantId:member.tenantId,clientId:7});
 });
 it('rejects detached, invalid or differently linked member sessions',async()=>{
   for(const m of [null,{...member,linkStatus:'PENDING'},{...member,legacyClientId:0}]){
     fake.member.mockResolvedValue(m);await expect(bindMemberCancellation('opaque')).rejects.toMatchObject({code:'BOOKING_NOT_FOUND_OR_UNAUTHORIZED'});
   }
   fake.member.mockResolvedValue(member);fake.device.mockResolvedValue({...device,accountId:'other'});
   await expect(bindMemberCancellation('opaque')).rejects.toMatchObject({code:'BOOKING_NOT_FOUND_OR_UNAUTHORIZED'});
 });
 it('requires installed metadata; no runtime DDL',async()=>{
   fake.query.mockResolvedValue({recordset:[{Ready:0}]});
   await expect(assertInstalledMemberCancellationSchema()).rejects.toMatchObject({code:'BOOKING_CANCELLATION_REQUIRES_STAFF'});
   expect(fake.query.mock.calls[0][0]).not.toMatch(/\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX)\b/i);
   fake.query.mockResolvedValue({recordset:[{Ready:1}]});
   await expect(assertInstalledMemberCancellationSchema()).resolves.toBeUndefined();
 });
 it('rechecks same owner in transaction and uses a locked, exact scope',async()=>{
   const binding=await bindMemberCancellation('opaque');const tx={} as Transaction;
   fake.query.mockResolvedValue({recordset:[valid()]});
   await assertMemberCancellationAdmission(tx,binding,19,'ABC');
   expect(fake.member).toHaveBeenLastCalledWith('opaque',tx);
   expect(fake.inputs).toMatchObject({tenantId:member.tenantId,clientId:7,bookingId:19,code:'ABC'});
   expect(fake.query.mock.calls[0][0]).toContain('UPDLOCK,HOLDLOCK');
   expect(fake.query.mock.calls[0][0]).toContain("br.BranchID=1 AND UPPER(br.BranchCode)=N'GLEEM'");
   expect(fake.query.mock.calls[0][0]).toContain("br.BranchID=3 AND UPPER(br.BranchCode)=N'CAMP_CAESAR'");
   expect(fake.query.mock.calls[0][0]).toContain('c.TenantId=@tenantId');
   expect(fake.query.mock.calls[0][0]).toContain('b.ClientID=@clientId');
   fake.member.mockResolvedValue({...member,legacyClientId:8});
   await expect(assertMemberCancellationAdmission(tx,binding,19,'ABC')).rejects.toMatchObject({code:'BOOKING_NOT_FOUND_OR_UNAUTHORIZED'});
   expect(fake.query).toHaveBeenCalledTimes(1);
 });
 it('blocks all guarded financial or unsupported states before any write',async()=>{
   const binding=await bindMemberCancellation('opaque');const tx={} as Transaction;
   for(const row of [
     {...valid(),HasHandoff:1},{...valid(),HasVoucher:1},{...valid(),HasOffer:1},
     {...valid(),HasAddonTransfer:1},{...valid(),UnsupportedLines:1},{...valid(),Source:'internal'},
     {...valid(),Notes:'[groomPackage]'},{...valid(),PublicWorkDate:null},{...valid(),StartTime:'15:00'},{...valid(),EndTime:'15:00'},{...valid(),Status:'rescheduled'},{...valid(),PublicCancelledAtUtc:'2030-01-01T12:00:00Z'},
   ]){
     fake.query.mockResolvedValue({recordset:[row]});
     await expect(assertMemberCancellationAdmission(tx,binding,19,'ABC')).rejects.toMatchObject({code:'BOOKING_CANCELLATION_REQUIRES_STAFF'});
   }
   for(const row of [{...valid(),ConvertedInvID:123},{...valid(),ConvertedInvType:'sale'},{...valid(),HasSameDaySale:1}]){
     fake.query.mockResolvedValue({recordset:[row]});
     await expect(assertMemberCancellationAdmission(tx,binding,19,'ABC')).rejects.toMatchObject({code:'BOOKING_HAS_PAYMENT'});
   }
   fake.query.mockResolvedValue({recordset:[{...valid(),AbsoluteStartUtc:'2020-01-01T12:00:00Z',AbsoluteEndUtc:'2020-01-01T12:30:00Z',PublicWorkDate:'2020-01-01',BookingDate:'2020-01-01'}]});
   await expect(assertMemberCancellationAdmission(tx,binding,19,'ABC')).rejects.toMatchObject({code:'BOOKING_CANCELLATION_WINDOW_CLOSED'});
 });
 it('rejects absent or ambiguous owner/scope results',async()=>{
   const binding=await bindMemberCancellation('opaque');const tx={} as Transaction;
   for(const rows of [[],[valid(),valid()],[{...valid(),BookingID:20}],[{...valid(),BranchMappings:2}],[{...valid(),OwnerCodeCount:2}]]){
     fake.query.mockResolvedValue({recordset:rows});
     await expect(assertMemberCancellationAdmission(tx,binding,19,'ABC')).rejects.toMatchObject({code:'BOOKING_NOT_FOUND_OR_UNAUTHORIZED'});
   }
 });
});