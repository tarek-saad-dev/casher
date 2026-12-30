import 'server-only';
import {createHash,randomBytes} from 'node:crypto';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {bindBookingSlotClaimTx} from './BookingSlotClaimSqlStore';
import {absoluteSlotStartsForInterval} from './slotClaimMath';
export type ScopedClaimBinding=Readonly<{tenantId:string|null|undefined;branchId:number;empId:number}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const configured=(env:NodeJS.ProcessEnv)=>(env.CUT_CLUB_AUTH_TENANT_ID??'').toLowerCase();
// Deliberately hard-OFF for production until every writer and reconciliation passes.
// Only the existing network-isolated disposable SQL Vitest fixture exercises ON.
export const CUT_SCOPED_CLAIMS_PRODUCTION_RELEASE_READY:boolean=false;
const isolatedFixture=(env:NodeJS.ProcessEnv)=>
  process.env.NODE_ENV==='test'&&env.NODE_ENV==='test'&&env.CI==='true'&&
  env.CUT_CLUB_EPHEMERAL_SQL==='1'&&env.CUT_CLUB_EPHEMERAL_HOST==='127.0.0.1';
const on=(env:NodeJS.ProcessEnv)=>
  (CUT_SCOPED_CLAIMS_PRODUCTION_RELEASE_READY||isolatedFixture(env))&&
  env.CUT_SCOPED_SLOT_CLAIMS_MODE==='enforce'&&uuid.test(configured(env));
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b;
const deny=()=>Error('SCOPED_CLAIMS_UNPROVEN');
export function cutScopedClaimsModeConfigured(env:NodeJS.ProcessEnv=process.env):boolean{return on(env);}
/** Interim unsupported legacy route fence. Unknown tenant or canonical branch drift may not bypass it. */
export function cutLegacyWriterFenced(tenantId:string|null|undefined,branchId:number,env:NodeJS.ProcessEnv=process.env):boolean{
  return on(env)&&(tenantId==null||[1,3].includes(branchId)||same(tenantId,configured(env)));
}
export function cutScopedClaimsRequested(tenantId:string|null|undefined,env:NodeJS.ProcessEnv=process.env):boolean{
  return on(env)&&same(tenantId,configured(env));
}
export async function acquireCutScopedEmployeeLock(tx:Transaction,empId:number){
  if(!Number.isSafeInteger(empId)||empId<1)throw deny();
  const {acquireBookingAppLock}=await import('@/lib/booking/publicBookingCreateLocks');
  // Cross-branch and cross-business-date: do not include branch or interval in this lock.
  await acquireBookingAppLock(tx,'booking:cut-scoped:emp:'+empId);
}
export async function resolveCutScopedClaimModeInTx(tx:Transaction,binding:ScopedClaimBinding,env:NodeJS.ProcessEnv=process.env):Promise<'legacy'|'cut_enforce'>{
  if(!on(env))return 'legacy'; // No DB reads, no behavior changes while OFF.
  const tenant=configured(env);
  const state=await tx.request().query<{Depth:number;State:number;Isolation:number}>(
    'SELECT @@TRANCOUNT AS Depth,XACT_STATE() AS State,transaction_isolation_level AS Isolation FROM sys.dm_exec_sessions WHERE session_id=@@SPID');
  const s=state.recordset[0];if(state.recordset.length!==1||!s||s.Depth<1||s.State!==1||s.Isolation!==4)throw deny();
  if(!Number.isSafeInteger(binding.branchId)||binding.branchId<1||!Number.isSafeInteger(binding.empId)||binding.empId<1)throw deny();
  const branch=await tx.request().input('branch',sql.Int,binding.branchId).query<{TenantId:string}>(`
    SELECT TenantId FROM dbo.Location WITH(HOLDLOCK) WHERE LegacyBranchId=@branch AND Status=N'active'`);
  const emp=await tx.request().input('emp',sql.Int,binding.empId).query<{TenantId:string;isActive:boolean}>(`
    SELECT TenantId,isActive FROM dbo.TblEmp WITH(HOLDLOCK) WHERE EmpID=@emp`);
  const relevant=same(binding.tenantId,tenant)||branch.recordset.some(r=>same(r.TenantId,tenant))||
    emp.recordset.some(r=>same(r.TenantId,tenant));
  if(!relevant)return 'legacy';
  if((binding.tenantId!=null&&!same(binding.tenantId,tenant))||![1,3].includes(binding.branchId)||
    branch.recordset.length!==1||!same(branch.recordset[0].TenantId,tenant)||emp.recordset.length!==1||
    !same(emp.recordset[0].TenantId,tenant)||!emp.recordset[0].isActive)throw deny();
  const pair=await tx.request().query<{BranchID:number;BranchCode:string;TenantId:string}>(`
    SELECT br.BranchID,br.BranchCode,l.TenantId FROM dbo.TblBranch br WITH(HOLDLOCK)
    JOIN dbo.Location l WITH(HOLDLOCK) ON l.LegacyBranchId=br.BranchID AND l.Status=N'active'
    WHERE br.BranchID IN (1,3) AND br.IsActive=1 ORDER BY br.BranchID`);
  const p=pair.recordset;
  if(p.length!==2||p[0].BranchID!==1||p[0].BranchCode.toUpperCase()!=='GLEEM'||p[1].BranchID!==3||
    p[1].BranchCode.toUpperCase()!=='CAMP_CAESAR'||p.some(r=>!same(r.TenantId,tenant)))throw deny();
  await acquireCutScopedEmployeeLock(tx,binding.empId);
  return 'cut_enforce';
}
export function mintScopedHolderCapability(){
  const proof=randomBytes(32).toString('base64url');
  return {proof,holderDigest:scopedHolderDigest(proof)};
}
export function scopedHolderDigest(proof:unknown):string{
  if(typeof proof!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(proof)||Buffer.from(proof,'base64url').toString('base64url')!==proof)throw deny();
  return createHash('sha256').update('cut-hold-holder-v1\0'+proof).digest('hex');
}
export function scopedHoldTokenShape(token:unknown):boolean{
  return typeof token==='string'&&/^t:[0-9a-f-]{36}:sc1_[0-9a-f]{32}$/.test(token);
}
export async function assertExactScopedBookingClaimsInTx(tx:Transaction,binding:ScopedClaimBinding&{bookingId:number;startAt:Date;endAt:Date}){
  const slots=absoluteSlotStartsForInterval({startAt:binding.startAt,endAt:binding.endAt});
  const claims=bindBookingSlotClaimTx(tx),rows=await claims.listByBookingId(binding.bookingId),expected=new Set(slots);
  if(!slots.length||slots.length>289||rows.length!==slots.length||
    new Set(rows.map(r=>r.absoluteSlotStartUtcMs)).size!==slots.length||
    rows.some(r=>r.bookingId!==binding.bookingId||r.empId!==binding.empId||r.branchId!==binding.branchId||
      r.claimType!=='BOOKING'||r.holdToken!==null||r.expiresAtUtcMs!==null||!expected.has(r.absoluteSlotStartUtcMs)||r.ownerKey!==rows[0].ownerKey))throw deny();
  return rows[0].ownerKey;
}
