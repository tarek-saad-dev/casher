import {describe,it,vi,expect,beforeEach} from 'vitest';
const fake=vi.hoisted(()=>({query:vi.fn(),session:vi.fn(),inputs:{} as Record<string,unknown>}));
vi.mock('@/lib/cut-club/memberOtp',()=>({getCutClubSession:fake.session,readCutClubSessionDevice:vi.fn()}));
vi.mock('@/lib/db',()=>{class Request{input(k:string,_t:unknown,v:unknown){fake.inputs[k]=v;return this;}query=fake.query;}return{getPool:async()=>({request:()=>new Request()}),sql:{Request,Int:'int',UniqueIdentifier:'uuid',NVarChar:(n:number)=>n}};});
import { memberCancellationCapabilityEnabled, readMemberCancellationCapabilities } from '@/lib/booking/memberBookingCancellationGuard';
const binding={sessionToken:'opaque',accountId:'a',tenantId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',clientId:1,phone:'01012345678'};
const selector={bookingId:19,code:'BK-TEST'};
const valid={BookingID:19,BookingCode:'BK-TEST',ConvertedInvID:null,ConvertedInvType:null,Source:'online',Notes:null,Status:'confirmed',PublicWorkDate:'2035-01-01',PublicDayOffset:0,AbsoluteStartUtc:'2035-01-01T12:00:00Z',AbsoluteEndUtc:'2035-01-01T12:30:00Z',BookingDate:'2035-01-01',StartTime:'14:00',EndTime:'14:30',PublicCancelledAtUtc:null,BranchMappings:1,OwnerCodeCount:1,HasSameDaySale:0,HasHandoff:0,HasVoucher:0,HasOffer:0,HasAddonTransfer:0,UnsupportedLines:0};
describe('customer action capability projection (read-only boundary)',()=>{
 beforeEach(()=>{fake.query.mockReset();fake.session.mockReset().mockResolvedValue({...binding,legacyClientId:binding.clientId,linkStatus:'ACTIVE'});fake.inputs={};});
 it('is opt-in only, not enabled by absent or non-true config',()=>{
   expect(memberCancellationCapabilityEnabled({})).toBe(false);
   expect(memberCancellationCapabilityEnabled({CUT_CLUB_MEMBER_CANCELLATION_ENABLED:'1'})).toBe(false);
   expect(memberCancellationCapabilityEnabled({CUT_CLUB_MEMBER_CANCELLATION_ENABLED:'true'})).toBe(true);
 });
 it('off or uninstalled schema never advertises action',async()=>{
   expect(await readMemberCancellationCapabilities(binding,[selector],{})).toEqual(new Set());
   expect(fake.query).not.toHaveBeenCalled();
   fake.query.mockResolvedValue({recordset:[{Ready:0}]});
   expect(await readMemberCancellationCapabilities(binding,[selector],{CUT_CLUB_MEMBER_CANCELLATION_ENABLED:'true'})).toEqual(new Set());
   expect(fake.query).toHaveBeenCalledTimes(1);
 });
 it('only advertises the exact eligible row and does not acquire update locks or write',async()=>{
   fake.query.mockResolvedValueOnce({recordset:[{Ready:1}]}).mockResolvedValueOnce({recordset:[valid]});
   expect(await readMemberCancellationCapabilities(binding,[selector],{CUT_CLUB_MEMBER_CANCELLATION_ENABLED:'true'})).toEqual(new Set([19]));
   expect(fake.inputs).toMatchObject({tenantId:binding.tenantId,clientId:1});
   const q=String(fake.query.mock.calls[1][0]);expect(q).toContain("br.BranchID=1 AND UPPER(br.BranchCode)=N'GLEEM'");expect(q).toContain("br.BranchID=3 AND UPPER(br.BranchCode)=N'CAMP_CAESAR'");expect(q).not.toMatch(/\b(UPDLOCK|HOLDLOCK|INSERT|UPDATE|DELETE|ALTER|CREATE)\b/i);
 });
 it('an invalid/ambiguous selector does not hide another exact eligible row',async()=>{
   fake.query.mockResolvedValueOnce({recordset:[{Ready:1}]}).mockResolvedValueOnce({recordset:[valid]});
   const caps=await readMemberCancellationCapabilities(binding,[selector,{bookingId:20,code:'BK-0000'},{bookingId:21,code:'BK-AAAA'},{bookingId:21,code:'BK-BBBB'}],{CUT_CLUB_MEMBER_CANCELLATION_ENABLED:'true'});
   expect(caps).toEqual(new Set([19]));expect(fake.inputs).toMatchObject({bookingId0:19,code0:'BK-TEST'});expect(fake.inputs).not.toHaveProperty('bookingId1');
 });
 it('does not advertise mismatched, ambiguous, paid, stale, incomplete or benefit-bound rows',async()=>{
   for(const rows of [[],[valid,valid],[{...valid,BookingCode:'BK-OTHER'}],[{...valid,OwnerCodeCount:2}],[{...valid,HasSameDaySale:1}],[{...valid,HasVoucher:1}],[{...valid,HasOffer:1}],[{...valid,StartTime:'15:00'}],[{...valid,PublicCancelledAtUtc:'2030-01-01T12:00:00Z'}],[{...valid,UnsupportedLines:1}]]){
     fake.query.mockReset().mockResolvedValueOnce({recordset:[{Ready:1}]}).mockResolvedValueOnce({recordset:rows});
     expect(await readMemberCancellationCapabilities(binding,[selector],{CUT_CLUB_MEMBER_CANCELLATION_ENABLED:'true'})).toEqual(new Set());
   }
 });
});