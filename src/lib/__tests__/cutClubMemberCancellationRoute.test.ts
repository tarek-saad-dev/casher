import { describe,it,expect,vi,beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
const fake=vi.hoisted(()=>({key:vi.fn(),enabled:vi.fn(),bind:vi.fn(),cancel:vi.fn()}));
vi.mock('@/lib/cut-club/memberOtp',()=>({secureBffKey:fake.key}));
vi.mock('@/lib/booking/memberBookingCancellationGuard',()=>({bindMemberCancellation:fake.bind,memberCancellationCapabilityEnabled:fake.enabled,MemberCancellationAdmissionError:class extends Error{}}));
vi.mock('@/lib/booking/publicBookingCancellation',()=>({cancelPublicBooking:fake.cancel,PublicBookingCancelError:class extends Error{}}));
import {POST} from '@/app/api/public/cut-club/booking/cancel/route';
const member={sessionToken:'opaque',tenantId:'a',accountId:'b',clientId:7,phone:'01012345678'};
const valid={code:'BK-TEST',requestId:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'};
const req=(body:unknown,session='opaque',query='')=>new NextRequest('https://fixture.example/api/public/cut-club/booking/cancel'+query,{method:'POST',headers:{authorization:'Bearer fixture','x-cut-club-session':session,'content-type':'application/json'},body:JSON.stringify(body)});
describe('signed member cancel route boundary',()=>{
 beforeEach(()=>{fake.key.mockReset().mockReturnValue(true);fake.enabled.mockReset().mockReturnValue(true);fake.bind.mockReset().mockResolvedValue(member);fake.cancel.mockReset().mockResolvedValue({body:{cancellation:{code:'BK-TEST',cancelledAt:'2030-01-01T00:00:00Z',idempotentReplay:false}}});});
 it('rejects unauthorized and missing session before contacting domain',async()=>{
  fake.key.mockReturnValue(false);expect((await POST(req(valid))).status).toBe(401);
  fake.key.mockReturnValue(true);expect((await POST(req(valid,''))).status).toBe(401);
  expect(fake.bind).not.toHaveBeenCalled();expect(fake.cancel).not.toHaveBeenCalled();
 });
 it('declines signed mutation when the feature is off before domain work',async()=>{fake.enabled.mockReturnValue(false);expect((await POST(req(valid))).status).toBe(503);expect(fake.bind).not.toHaveBeenCalled();expect(fake.cancel).not.toHaveBeenCalled();});
 it('rejects ambiguous selectors and invalid request IDs',async()=>{
  for(const body of [{...valid,phone:'01011111111'},{...valid,tenantId:'a'},{...valid,requestId:'bad'}])expect((await POST(req(body))).status).toBe(400);
  expect((await POST(req(valid,'opaque','?branch=x'))).status).toBe(400);expect(fake.cancel).not.toHaveBeenCalled();
 });
 it('uses only session identity, derives stable request key, and returns bounded response',async()=>{
  const response=await POST(req(valid));expect(response.status).toBe(200);expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.json()).toEqual({ok:true,cancellation:{code:'BK-TEST',status:'cancelled',cancelledAt:'2030-01-01T00:00:00Z',idempotentReplay:false}});
  expect(fake.cancel.mock.calls[0][0]).toMatchObject({tenantId:member.tenantId,phone:member.phone,memberBinding:member,code:valid.code});
  await POST(req(valid));expect(fake.cancel.mock.calls[0][0].idempotencyKey).toBe(fake.cancel.mock.calls[1][0].idempotencyKey);
 });
});