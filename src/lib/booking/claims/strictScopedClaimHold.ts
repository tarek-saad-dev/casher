/**
 * Internal, dormant CUT scoped hold lifecycle primitives. No routes, mode flag,
 * runtime DDL or global enforcement changes. Caller MUST already possess a
 * verified server-side holder binding (not a JSON/sessionKey supplied by the
 * browser) and pass the same SERIALIZABLE transaction as canonical scheduling
 * and booking creation. The token is minted here, never chosen by the client.
 */
import 'server-only';
import type {Transaction} from 'mssql';
import {createHash,randomBytes} from 'node:crypto';
import {sql} from '@/lib/db';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {absoluteSlotStartsForInterval} from './slotClaimMath';
import {txClaimHoldInterval} from './slotClaimOps';

export type VerifiedScopedHolder=Readonly<{tenantId:string;holderDigest:string}>;
export type ScopedHoldInterval=Readonly<{branchId:number;empId:number;businessDate:string;startAt:Date;endAt:Date}>;
export type ScopedHoldRequest=ScopedHoldInterval&Readonly<{holdToken:string}>;
export type ScopedHoldConsume=ScopedHoldRequest&Readonly<{bookingId:number;expectedClientId:number}>;
const TTL=5*60_000;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const deny=()=>Error('HOLD_SCOPE_UNPROVEN');
const positive=(n:number)=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const ms=(v:unknown)=>v instanceof Date?v.getTime():typeof v==='string'?new Date(v).getTime():NaN;
const same=(a:unknown,b:unknown)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const owner=(h:VerifiedScopedHolder,token:string)=>createHash('sha256').update('cut-scoped-hold-v1\0'+h.tenantId.toLowerCase()+'\0'+h.holderDigest+'\0'+token).digest('hex');

function checked(holder:VerifiedScopedHolder,i:ScopedHoldInterval){
  const tenantId=holder.tenantId.toLowerCase();
  if(!UUID.test(tenantId)||!same(tenantId,process.env.CUT_CLUB_AUTH_TENANT_ID??'')||!DIGEST.test(holder.holderDigest)||
    ![1,3].includes(i.branchId)||!positive(i.empId)||!/^\d{4}-\d{2}-\d{2}$/.test(i.businessDate))throw deny();
  const business=new Date(i.businessDate+'T00:00:00Z');
  if(!Number.isFinite(business.getTime())||business.toISOString().slice(0,10)!==i.businessDate)throw deny();
  const start=ms(i.startAt),end=ms(i.endAt);
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>86400000)throw deny();
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(i.startAt);
  const part=(type:string)=>parts.find(p=>p.type===type)?.value??'';
  const day=part('year')+'-'+part('month')+'-'+part('day');
  const following=new Date(business.getTime()+86400000).toISOString().slice(0,10);
  if(day!==i.businessDate&&day!==following)throw deny();
  const slots=absoluteSlotStartsForInterval({startAt:i.startAt,endAt:i.endAt});
  if(!slots.length||slots.length>289)throw deny();
  return {tenantId,start,end,slots};
}
function tokenOk(token:string,tenant:string){
  return typeof token==='string'&&token.length<=80&&token.startsWith('t:'+tenant+':sc1_')&&
    /^[0-9a-f]{32}$/.test(token.slice(('t:'+tenant+':sc1_').length));
}
async function proveScope(tx:Transaction,h:VerifiedScopedHolder,i:ScopedHoldInterval){
  const {cutScopedClaimsRuntimeAvailable}=await import('./cutScopedClaimsPolicy');
  if(!cutScopedClaimsRuntimeAvailable())throw deny();
  const proof=checked(h,i);
  const state=await tx.request().query<{Depth:number;State:number;Isolation:number;Now:Date}>(`
    SELECT @@TRANCOUNT AS Depth,XACT_STATE() AS State,transaction_isolation_level AS Isolation,
      SYSUTCDATETIME() AS Now FROM sys.dm_exec_sessions WHERE session_id=@@SPID
  `);
  const s=state.recordset[0];
  if(state.recordset.length!==1||!s||s.Depth<1||s.State!==1||s.Isolation!==4||!Number.isFinite(ms(s.Now)))throw deny();
  const map=await tx.request().query<{BranchID:number;BranchCode:string;TenantId:string}>(`
    SELECT br.BranchID,br.BranchCode,l.TenantId FROM dbo.TblBranch br WITH(HOLDLOCK)
    JOIN dbo.Location l WITH(HOLDLOCK) ON l.LegacyBranchId=br.BranchID AND l.Status=N'active'
    WHERE br.BranchID IN (1,3) AND br.IsActive=1 ORDER BY br.BranchID
  `);
  const pairs=map.recordset;
  if(pairs.length!==2||pairs[0].BranchID!==1||pairs[0].BranchCode.toUpperCase()!=='GLEEM'||
    pairs[1].BranchID!==3||pairs[1].BranchCode.toUpperCase()!=='CAMP_CAESAR'||
    pairs.some(x=>!same(x.TenantId,proof.tenantId)))throw deny();
  const e=await tx.request().input('emp',sql.Int,i.empId).query<{TenantId:string;isActive:boolean}>(`
    SELECT TenantId,isActive FROM dbo.TblEmp WITH(HOLDLOCK) WHERE EmpID=@emp
  `);
  if(e.recordset.length!==1||!same(e.recordset[0].TenantId,proof.tenantId)||!e.recordset[0].isActive)throw deny();
  const {acquireCutScopedEmployeeLock}=await import('./cutScopedClaimsPolicy');
  await acquireCutScopedEmployeeLock(tx,i.empId);
  return {...proof,now:ms(s.Now)};
}
type HoldRow={HoldID:number|string;BranchID:number;EmpID:number;BusinessDate:string;StartAt:Date;EndAt:Date;Status:string;ExpiresAt:Date;HoldKey:string;SessionKey:string|null};
async function lockHold(tx:Transaction,h:VerifiedScopedHolder,i:ScopedHoldRequest){
  const p=await proveScope(tx,h,i);
  if(!tokenOk(i.holdToken,p.tenantId))throw deny();
  const r=await tx.request().input('token',sql.NVarChar(200),i.holdToken).query<HoldRow>(`
    SELECT HoldID,BranchID,EmpID,CONVERT(char(10),BusinessDate,23) AS BusinessDate,
      StartAt,EndAt,Status,ExpiresAt,HoldKey,SessionKey FROM dbo.TblBookingHold WITH(UPDLOCK,HOLDLOCK)
    WHERE HoldKey=@token
  `);
  const row=r.recordset[0],holdId=Number(row?.HoldID);
  if(r.recordset.length!==1||!row||!Number.isSafeInteger(holdId)||holdId<=0||row.HoldKey!==i.holdToken||
    row.SessionKey!==h.holderDigest||row.BranchID!==i.branchId||row.EmpID!==i.empId||
    row.BusinessDate!==i.businessDate||ms(row.StartAt)!==p.start||ms(row.EndAt)!==p.end||
    !Number.isFinite(ms(row.ExpiresAt)))throw deny();
  return {p,row,holdId,ownerKey:owner(h,i.holdToken),claims:bindBookingSlotClaimTx(tx)};
}
type Locked=Awaited<ReturnType<typeof lockHold>>;
async function exactHoldClaims(i:ScopedHoldRequest,l:Locked){
  const rows=await l.claims.listByHoldToken(i.holdToken),expected=new Set(l.p.slots),expires=ms(l.row.ExpiresAt);
  if(l.row.Status!=='active'||expires<=l.p.now||rows.length!==expected.size||
     new Set(rows.map(r=>r.absoluteSlotStartUtcMs)).size!==expected.size||
     rows.some(r=>r.empId!==i.empId||r.branchId!==i.branchId||r.claimType!=='HOLD'||
       r.holdToken!==i.holdToken||r.bookingId!==null||r.ownerKey!==l.ownerKey||
       r.expiresAtUtcMs!==expires||!expected.has(r.absoluteSlotStartUtcMs)))throw deny();
  return rows.length;
}
async function mark(tx:Transaction,i:ScopedHoldRequest,l:Locked,status:'released'|'consumed'){
  const q=tx.request().input('id',sql.BigInt,l.holdId).input('token',sql.NVarChar(200),i.holdToken)
    .input('holder',sql.NVarChar(120),l.row.SessionKey);
  const fixed=status==='released'?"Status=N'released',ReleasedAt=SYSUTCDATETIME()":"Status=N'consumed',ConsumedAt=SYSUTCDATETIME()";
  const r=await q.query(`UPDATE dbo.TblBookingHold SET ${fixed}
    WHERE HoldID=@id AND HoldKey=@token AND SessionKey=@holder AND Status=N'active' AND ExpiresAt>SYSUTCDATETIME();
    SELECT @@ROWCOUNT AS n;`);
  if(Number(r.recordset[0]?.n)!==1)throw deny();
}
export async function createStrictScopedClaimHoldInTx(tx:Transaction,holder:VerifiedScopedHolder,interval:ScopedHoldInterval):Promise<{holdToken:string;expiresAt:Date}>{
  const p=await proveScope(tx,holder,interval);
  // bounded cleanup under the same cross-branch employee lock; never touch unrelated holders.
  const expired=await tx.request().input('emp',sql.Int,interval.empId)
    .input('prefix',sql.NVarChar(200),'t:'+p.tenantId+':sc1[_]%').query<{HoldKey:string}>(`
      SELECT TOP(21) HoldKey FROM dbo.TblBookingHold WITH(UPDLOCK,HOLDLOCK)
      WHERE EmpID=@emp AND Status=N'active' AND ExpiresAt<=SYSUTCDATETIME() AND HoldKey LIKE @prefix
      ORDER BY HoldID
    `);
  if(expired.recordset.length>20)throw deny();
  for(const row of expired.recordset)await expireStrictScopedClaimHoldInTx(tx,row.HoldKey);
  // Same strict transaction-bound occupancy proof as scoped queue/member writers.
  const {assertEmployeeIntervalAvailable}=await import('@/lib/scheduleIntegrity');
  await assertEmployeeIntervalAvailable({empId:interval.empId,branchId:interval.branchId,operationalDate:interval.businessDate,
    startAt:interval.startAt,endAt:interval.endAt,transaction:tx,installedSchemaOnly:true});
  const holdToken='t:'+p.tenantId+':sc1_'+randomBytes(16).toString('hex');
  const expiresAt=new Date(p.now+TTL),ownerKey=owner(holder,holdToken);
  // Preserve existing legacy overlap guard. Caller still runs authoritative
  // booking/queue/working-window checks and canonical scheduling locks.
  const collision=await tx.request().input('emp',sql.Int,interval.empId)
    .input('start',sql.DateTime2,interval.startAt).input('end',sql.DateTime2,interval.endAt)
    .query(`SELECT TOP(1) HoldID FROM dbo.TblBookingHold WITH(UPDLOCK,HOLDLOCK)
      WHERE EmpID=@emp AND Status=N'active' AND ExpiresAt>SYSUTCDATETIME() AND StartAt<@end AND EndAt>@start`);
  if(collision.recordset.length)throw deny();
  const r=await tx.request().input('branch',sql.Int,interval.branchId).input('emp',sql.Int,interval.empId)
    .input('date',sql.Date,interval.businessDate).input('start',sql.DateTime2,interval.startAt)
    .input('end',sql.DateTime2,interval.endAt).input('expires',sql.DateTime2,expiresAt)
    .input('token',sql.NVarChar(200),holdToken).input('holder',sql.NVarChar(120),holder.holderDigest).query(`
      INSERT dbo.TblBookingHold(BranchID,EmpID,BusinessDate,StartAt,EndAt,ExpiresAt,Status,HoldKey,SessionKey)
      VALUES(@branch,@emp,@date,@start,@end,@expires,N'active',@token,@holder); SELECT @@ROWCOUNT AS n;`);
  if(Number(r.recordset[0]?.n)!==1)throw deny();
  const claims=bindBookingSlotClaimTx(tx);
  await txClaimHoldInterval(claims,{empId:interval.empId,branchId:interval.branchId,startAt:interval.startAt,
    endAt:interval.endAt,holdToken,ownerKey,nowMs:p.now,ttlMs:TTL});
  // Re-read persisted exact source and claims before the caller can commit.
  await exactHoldClaims({...interval,holdToken},await lockHold(tx,holder,{...interval,holdToken}));
  return {holdToken,expiresAt};
}
export async function releaseStrictScopedClaimHoldInTx(tx:Transaction,holder:VerifiedScopedHolder,request:ScopedHoldRequest):Promise<'released'|'replay'>{
  const l=await lockHold(tx,holder,request);
  if(l.row.Status==='released'){
    if((await l.claims.listByHoldToken(request.holdToken)).length!==0)throw deny();
    return 'replay';
  }
  const n=await exactHoldClaims(request,l);
  if(await l.claims.deleteByHoldToken(request.holdToken)!==n)throw deny();
  await mark(tx,request,l,'released');
  return 'released';
}
async function proveBooking(tx:Transaction,i:ScopedHoldConsume,l:Locked){
  if(!positive(i.bookingId)||!positive(i.expectedClientId))throw deny();
  const r=await tx.request().input('id',sql.Int,i.bookingId).query<{BookingID:number;BranchID:number;AssignedEmpID:number;ClientID:number;Status:string;AbsoluteStartUtc:Date;AbsoluteEndUtc:Date;TenantId:string}>(`
    SELECT b.BookingID,b.BranchID,b.AssignedEmpID,b.ClientID,b.Status,b.AbsoluteStartUtc,b.AbsoluteEndUtc,c.TenantId
    FROM dbo.Bookings b WITH(UPDLOCK,HOLDLOCK) JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID
    WHERE b.BookingID=@id
  `);
  const b=r.recordset[0];
  if(r.recordset.length!==1||!b||b.BookingID!==i.bookingId||b.BranchID!==i.branchId||b.AssignedEmpID!==i.empId||
     b.ClientID!==i.expectedClientId||!same(b.TenantId,l.p.tenantId)||b.Status!=='confirmed'||
     ms(b.AbsoluteStartUtc)!==l.p.start||ms(b.AbsoluteEndUtc)!==l.p.end)throw deny();
}
async function proveConverted(i:ScopedHoldConsume,l:Locked){
  const rows=await l.claims.listByBookingId(i.bookingId),expected=new Set(l.p.slots);
  if(rows.length!==expected.size||new Set(rows.map(r=>r.absoluteSlotStartUtcMs)).size!==expected.size||
     rows.some(r=>r.empId!==i.empId||r.branchId!==i.branchId||r.claimType!=='BOOKING'||r.bookingId!==i.bookingId||
       r.holdToken!==null||r.expiresAtUtcMs!==null||r.ownerKey!==l.ownerKey||!expected.has(r.absoluteSlotStartUtcMs))||
     (await l.claims.listByHoldToken(i.holdToken)).length!==0)throw deny();
}
export async function consumeStrictScopedClaimHoldInTx(tx:Transaction,holder:VerifiedScopedHolder,request:ScopedHoldConsume):Promise<'consumed'|'replay'>{
  const l=await lockHold(tx,holder,request);await proveBooking(tx,request,l);
  if(l.row.Status==='consumed'){await proveConverted(request,l);return 'replay';}
  const n=await exactHoldClaims(request,l);
  if((await l.claims.listByBookingId(request.bookingId)).length!==0)throw deny();
  if(await l.claims.convertHoldToBooking({holdToken:request.holdToken,bookingId:request.bookingId,ownerKey:l.ownerKey})!==n)throw deny();
  await mark(tx,request,l,'consumed');
  await proveConverted(request,l);
  return 'consumed';
}

/** Release route derives exact holder interval from the locked stored token; no selector fields from browser. */
export async function releaseStrictScopedClaimHoldByTokenInTx(tx:Transaction,holder:VerifiedScopedHolder,token:string){
  const {cutScopedClaimsRuntimeAvailable}=await import('./cutScopedClaimsPolicy');
  if(!cutScopedClaimsRuntimeAvailable())throw deny();
  if(!tokenOk(token,holder.tenantId.toLowerCase())||!DIGEST.test(holder.holderDigest))throw deny();
  const r=await tx.request().input('token',sql.NVarChar(200),token).query<HoldRow>(`
    SELECT HoldID,BranchID,EmpID,CONVERT(char(10),BusinessDate,23) AS BusinessDate,
      StartAt,EndAt,Status,ExpiresAt,HoldKey,SessionKey FROM dbo.TblBookingHold WITH(UPDLOCK,HOLDLOCK) WHERE HoldKey=@token`);
  const row=r.recordset[0];if(r.recordset.length!==1||!row||row.HoldKey!==token||row.SessionKey!==holder.holderDigest)throw deny();
  return releaseStrictScopedClaimHoldInTx(tx,holder,{holdToken:token,branchId:row.BranchID,empId:row.EmpID,
    businessDate:row.BusinessDate,startAt:row.StartAt,endAt:row.EndAt});
}

/** System cleanup only. Expired claims may already have been purged by a competing
 * expiry-aware claimant; verify any remaining rows exactly before terminalizing. */
export async function expireStrictScopedClaimHoldInTx(tx:Transaction,token:string):Promise<'expired'|'replay'>{
  const {cutScopedClaimsRuntimeAvailable}=await import('./cutScopedClaimsPolicy');
  if(!cutScopedClaimsRuntimeAvailable())throw deny();
  const tenantId=token.slice(2,38);
  if(!tokenOk(token,tenantId))throw deny();
  const r=await tx.request().input('token',sql.NVarChar(200),token).query<HoldRow>(`
    SELECT HoldID,BranchID,EmpID,CONVERT(char(10),BusinessDate,23) AS BusinessDate,
    StartAt,EndAt,Status,ExpiresAt,HoldKey,SessionKey FROM dbo.TblBookingHold WITH(UPDLOCK,HOLDLOCK) WHERE HoldKey=@token`);
  const row=r.recordset[0];
  if(r.recordset.length!==1||!row||row.HoldKey!==token||!row.SessionKey||!DIGEST.test(row.SessionKey))throw deny();
  const i={holdToken:token,branchId:row.BranchID,empId:row.EmpID,businessDate:row.BusinessDate,startAt:row.StartAt,endAt:row.EndAt};
  const l=await lockHold(tx,{tenantId,holderDigest:row.SessionKey},i);
  const expires=ms(l.row.ExpiresAt),rows=await l.claims.listByHoldToken(token),slots=new Set(l.p.slots);
  if(expires>l.p.now)throw deny();
  if(l.row.Status==='expired'){if(rows.length)throw deny();return 'replay';}
  if(l.row.Status!=='active'||new Set(rows.map(r=>r.absoluteSlotStartUtcMs)).size!==rows.length||
    rows.some(r=>r.claimType!=='HOLD'||r.empId!==i.empId||r.branchId!==i.branchId||r.holdToken!==token||
      r.bookingId!==null||r.ownerKey!==l.ownerKey||r.expiresAtUtcMs!==expires||!slots.has(r.absoluteSlotStartUtcMs)))throw deny();
  if(await l.claims.deleteByHoldToken(token)!==rows.length)throw deny();
  const changed=await tx.request().input('id',sql.BigInt,l.holdId).input('token',sql.NVarChar(200),token)
    .input('holder',sql.NVarChar(120),row.SessionKey).query(`
      UPDATE dbo.TblBookingHold SET Status=N'expired' WHERE HoldID=@id AND HoldKey=@token AND SessionKey=@holder
        AND Status=N'active' AND ExpiresAt<=SYSUTCDATETIME(); SELECT @@ROWCOUNT n;`);
  if(Number(changed.recordset[0]?.n)!==1)throw deny();
  return 'expired';
}
