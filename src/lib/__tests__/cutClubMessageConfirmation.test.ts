import { beforeEach,afterEach,describe,expect,it,vi } from "vitest";
const mocks=vi.hoisted(()=>({getPool:vi.fn(),send:vi.fn(),verify:vi.fn(),startMessage:vi.fn(),consumeMessage:vi.fn()}));
vi.mock("@/lib/db",()=>({getPool:mocks.getPool,sql:{Char:vi.fn((x)=>"Char"+x),NVarChar:vi.fn((x)=>"NVarChar"+x),VarChar:vi.fn((x)=>"VarChar"+x),UniqueIdentifier:"uuid",DateTime2:"dt2",Int:"int"}}));
vi.mock("@/lib/integrations/drvowaClient",()=>({sendDrvowaCutClubOtp:mocks.send,verifyDrvowaCutClubOtp:mocks.verify,startDrvowaCutClubMessage:mocks.startMessage,consumeDrvowaCutClubMessage:mocks.consumeMessage}));
import {startCutClubMessageConfirmation,pollCutClubMessageConfirmation,cancelCutClubMessageConfirmation,digestToken,newOpaque} from "../cut-club/memberOtp";
const tenant="413d433e-f36b-1410-8820-009ec495c7e1",challenge="c2fcb8a7-2539-42e9-8d2a-c4b6cdf32791",phone="201001234567";
const fake=(verifyRow?:Record<string,unknown>)=>{
  const inputs:unknown[][]=[];
  const request={input:vi.fn(function(this:unknown,...args:unknown[]){inputs.push(args);return this;}),query:vi.fn(async(q:string)=>({
    recordset:q.includes("AS Ready")?[{Ready:1}]:q.includes("OUTPUT INSERTED.PhoneNormalized")&&verifyRow?[verifyRow]:[],
    rowsAffected:[1],
  }))};
  mocks.getPool.mockResolvedValue({request:()=>request});
  return {request,inputs};
};
describe("CUT CLUB message login browser pending capability",()=>{
 beforeEach(()=>{
   vi.resetAllMocks();
   vi.stubEnv("CUT_CLUB_MEMBER_WALLET_ENABLED","true");
   vi.stubEnv("CUT_CLUB_AUTH_TENANT_ID",tenant);
   vi.stubEnv("CUT_CLUB_AUTH_TENANT_CODE","CUT_SALON_TEST");
   vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_DESTINATION_PHONE","201012345678");
 });
 afterEach(()=>vi.unstubAllEnvs());
 it("defaults off before provider or DB access",async()=>{
   vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","false");
   await expect(startCutClubMessageConfirmation("01001234567","LOGIN")).rejects.toThrow();
   await expect(pollCutClubMessageConfirmation(newOpaque())).rejects.toThrow();
   await expect(cancelCutClubMessageConfirmation(newOpaque())).rejects.toThrow();
   expect(mocks.getPool).not.toHaveBeenCalled();expect(mocks.startMessage).not.toHaveBeenCalled();
 });
 it("stores only originating browser capability digest and exact provider challenge; no OTP sent",async()=>{
   vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");
   const {request,inputs}=fake();
   const message="CUT CLUB: أؤكد تسجيل الدخول. طلب: "+"A".repeat(32);
   mocks.startMessage.mockResolvedValue({challengeId:challenge,expiresAtUtc:new Date(Date.now()+110000).toISOString(),destinationPhone:"201012345678",message});
   const started=await startCutClubMessageConfirmation("01001234567","LOGIN");
   expect(started.pendingToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
   expect(started.message).toBe(message);
   expect(mocks.startMessage).toHaveBeenCalledWith(expect.objectContaining({phone,purpose:"LOGIN"}));
   expect(JSON.stringify(inputs)).not.toContain(started.pendingToken);
   expect(JSON.stringify(inputs)).not.toContain(message);
   expect(inputs.some(x=>x[0]==="digest"&&x[2]===digestToken(started.pendingToken))).toBe(true);
   expect(request.query.mock.calls.some(([q])=>q.includes("INSERT dbo.CutClubMessagePending"))).toBe(true);
   expect(mocks.send).not.toHaveBeenCalled();
 });
 it("a pending or mismatched provider response does not create a member/session",async()=>{
   vi.stubEnv("CUT_CLUB_MESSAGE_CONFIRMATION_ENABLED","true");
   const {request}=fake({PhoneNormalized:phone,Purpose:"LOGIN",ChallengeID:challenge});
   mocks.consumeMessage.mockResolvedValue({status:"PENDING",verified:false});
   expect(await pollCutClubMessageConfirmation(newOpaque())).toEqual({status:"PENDING"});
   expect(request.query.mock.calls.some(([q])=>q.includes("SET Status='READY'"))).toBe(true);
   expect(request.query.mock.calls.some(([q])=>q.includes("INSERT dbo.CutClubCustomerSession"))).toBe(false);
   expect(mocks.verify).not.toHaveBeenCalled();
   mocks.consumeMessage.mockResolvedValue({status:"VERIFIED",verified:true,phoneNormalized:"201199999999",purpose:"LOGIN"});
   await expect(pollCutClubMessageConfirmation(newOpaque())).rejects.toThrow("OTP_PROVIDER_INVALID_RESPONSE");
   expect(request.query.mock.calls.some(([q])=>q.includes("INSERT dbo.CutClubCustomerSession"))).toBe(false);
 });
});
