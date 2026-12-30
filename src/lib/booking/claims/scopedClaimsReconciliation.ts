import 'server-only';
import {createHash} from 'node:crypto';
import type {Transaction} from 'mssql';
import {sql} from '@/lib/db';
import {readScopedCanonicalBookingInterval,type StoredArrivalInterval} from '@/lib/booking/arrivalDuration';
import {absoluteSlotStartsForInterval} from './slotClaimMath';

const ROW_CAP=250,CLAIM_CAP=20000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const eq=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b;
const ms=(v:unknown)=>v instanceof Date?v.getTime():NaN;
const positive=(n:unknown)=>Number.isSafeInteger(n)&&Number(n)>0;
type Counters={activeBookings:number;bookingClaimMismatches:number;activeHolds:number;holdClaimMismatches:number;expiredActiveHolds:number;orphanClaims:number;activeQueues:number;queueTimingMismatches:number;assignedAddons:number;addonTimingMismatches:number;conflictingIntervals:number};
export const RECONCILIATION_REASONS=['NONE','LOCAL_IDENTITY_UNPROVEN','CUT_SCOPE_UNPROVEN','ENTITLEMENT_OR_MEMBER_SCHEMA_UNPROVEN','INSTALLED_SCHEMA_UNPROVEN','TRANSACTION_UNPROVEN','LOCK_OR_TIMEOUT','BUDGET_EXCEEDED','SOURCE_EVIDENCE_UNPROVEN','READ_UNAVAILABLE'] as const;
export type ReconciliationReason=typeof RECONCILIATION_REASONS[number];
export function reconciliationFailureReason(error:unknown,deadline:number):ReconciliationReason{
 if(Date.now()>deadline)return 'BUDGET_EXCEEDED';
 const e=error as {number?:unknown;code?:unknown;originalError?:{info?:{number?:unknown}}}|null;
 if(e?.number===1222||e?.originalError?.info?.number===1222||e?.code==='ETIMEOUT')return 'LOCK_OR_TIMEOUT';
 return 'READ_UNAVAILABLE';
}
type Report=Counters&{scopeVerified:boolean;complete:boolean;ready:boolean;incompleteReason:ReconciliationReason};
type Claim={EmpID:number;BranchID:number;AbsoluteSlotStartUtc:Date;ClaimType:string;HoldToken:string|null;BookingID:number|null;OwnerKey:string|null;ExpiresAtUtc:Date|null;EmpTenant:string;EmpActive:boolean;BBranch:number|null;BEmp:number|null;BClientTenant:string|null;HBranch:number|null;HEmp:number|null;HSession:string|null;HExpires:Date|null};
type Interval={emp:number;start:number;end:number;kind:'booking'|'hold'|'queue'|'addon';bookingId:number|null};
const fresh=():Counters=>({activeBookings:0,bookingClaimMismatches:0,activeHolds:0,holdClaimMismatches:0,expiredActiveHolds:0,orphanClaims:0,activeQueues:0,queueTimingMismatches:0,assignedAddons:0,addonTimingMismatches:0,conflictingIntervals:0});
const validBinding=(row:{BranchID:number;EmpID:number;EmpTenant:string;EmpActive:boolean},tenant:string)=>[1,3].includes(row.BranchID)&&positive(row.EmpID)&&eq(row.EmpTenant,tenant)&&row.EmpActive===true;
function exactSlots(rows:Claim[],emp:number,branch:number,start:number,end:number,check:(c:Claim)=>boolean){
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>86400000)return false;
 const expected=new Set(absoluteSlotStartsForInterval({startAt:new Date(start),endAt:new Date(end)}));
 return expected.size>0&&expected.size<=289&&rows.length===expected.size&&new Set(rows.map(c=>ms(c.AbsoluteSlotStartUtc))).size===expected.size&&
  rows.every(c=>c.EmpID===emp&&c.BranchID===branch&&expected.has(ms(c.AbsoluteSlotStartUtc))&&check(c));
}
/**
 * Internal bounded READ-ONLY structural inventory. No routes or release flag.
 * Deliberately works while hard OFF: this cannot activate, repair, backfill or
 * prove full writer/release readiness. Caller needs independently authorized
 * transaction and tenant binding. Return strictly aggregate facts, never IDs,
 * hold tokens, customer data, raw SQL errors or config. An incomplete inventory
 * is not a clean result.
 */
export async function readScopedClaimsReconciliationInTx(tx:Transaction,tenantId:string,deadline=Date.now()+5000):Promise<Report>{
 const counters=fresh();let scopeVerified=false;
 const incomplete=(incompleteReason:ReconciliationReason)=>({...fresh(),scopeVerified,complete:false,ready:false,incompleteReason});
 const tenant=tenantId.toLowerCase();
 if(!uuid.test(tenant)||!eq(process.env.CUT_CLUB_AUTH_TENANT_ID??'',tenant))return incomplete('CUT_SCOPE_UNPROVEN');
 try{
  const state=await tx.request().query<{Depth:number;State:number;Isolation:number;Now:Date}>(`SELECT @@TRANCOUNT Depth,XACT_STATE() State,transaction_isolation_level Isolation,SYSUTCDATETIME() [Now] FROM sys.dm_exec_sessions WHERE session_id=@@SPID`);
  const s=state.recordset[0];if(state.recordset.length!==1||!s||s.Depth<1||s.State!==1||s.Isolation!==4||!Number.isFinite(ms(s.Now)))return incomplete('TRANSACTION_UNPROVEN');
  const now=ms(s.Now);
  const pair=await tx.request().query<{BranchID:number;BranchCode:string;TenantId:string}>(`SELECT b.BranchID,b.BranchCode,l.TenantId FROM dbo.TblBranch b WITH(HOLDLOCK) JOIN dbo.Location l WITH(HOLDLOCK) ON l.LegacyBranchId=b.BranchID AND l.Status=N'active' WHERE b.BranchID IN(1,3) AND b.IsActive=1 ORDER BY b.BranchID`);
  const rows=pair.recordset;if(rows.length!==2||rows[0].BranchID!==1||rows[0].BranchCode.toUpperCase()!=='GLEEM'||rows[1].BranchID!==3||rows[1].BranchCode.toUpperCase()!=='CAMP_CAESAR'||rows.some(row=>!eq(row.TenantId,tenant)))return incomplete('CUT_SCOPE_UNPROVEN');
  scopeVerified=true;
  const request=()=>{if(Date.now()>deadline)throw Error('SCOPED_RECONCILIATION_BUDGET');return tx.request().input('tenant',sql.UniqueIdentifier,tenant);};
  type Booking=StoredArrivalInterval&{BookingID:number;BranchID:number;EmpID:number;EmpTenant:string;EmpActive:boolean;ClientTenant:string;ConvertedInvID:number|null;ConvertedInvType:string|null};
  const bookings=(await request().query<Booking>(`SELECT TOP(251) b.BookingID,b.BranchID,b.AssignedEmpID EmpID,e.TenantId EmpTenant,e.isActive EmpActive,c.TenantId ClientTenant,b.ConvertedInvID,b.ConvertedInvType,
     b.BookingDate,b.StartTime,b.EndTime,b.PublicWorkDate,b.PublicDayOffset,b.AbsoluteStartUtc,b.AbsoluteEndUtc
    FROM dbo.Bookings b WITH(HOLDLOCK) LEFT JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=b.AssignedEmpID LEFT JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=b.ClientID
    WHERE b.Status IN(N'pending',N'confirmed',N'rescheduled',N'arrived',N'queued',N'in_service') AND (b.BranchID IN(1,3) OR e.TenantId=@tenant OR c.TenantId=@tenant) ORDER BY b.BookingID`)).recordset;
  type Hold={HoldKey:string;SessionKey:string|null;BranchID:number;EmpID:number;EmpTenant:string;EmpActive:boolean;StartAt:Date;EndAt:Date;ExpiresAt:Date};
  const holds=(await request().query<Hold>(`SELECT TOP(251) h.HoldKey,h.SessionKey,h.BranchID,h.EmpID,e.TenantId EmpTenant,e.isActive EmpActive,h.StartAt,h.EndAt,h.ExpiresAt
   FROM dbo.TblBookingHold h WITH(HOLDLOCK) LEFT JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=h.EmpID
   WHERE h.Status=N'active' AND (h.BranchID IN(1,3) OR e.TenantId=@tenant) ORDER BY h.HoldID`)).recordset;
  const claims=(await request().query<Claim>(`SELECT TOP(20001) sc.EmpID,sc.BranchID,sc.AbsoluteSlotStartUtc,sc.ClaimType,sc.HoldToken,sc.BookingID,sc.OwnerKey,sc.ExpiresAtUtc,e.TenantId EmpTenant,e.isActive EmpActive,
   b.BranchID BBranch,b.AssignedEmpID BEmp,bc.TenantId BClientTenant,h.BranchID HBranch,h.EmpID HEmp,h.SessionKey HSession,h.ExpiresAt HExpires
   FROM dbo.TblBookingSlotClaim sc WITH(HOLDLOCK) LEFT JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=sc.EmpID
   LEFT JOIN dbo.Bookings b WITH(HOLDLOCK) ON b.BookingID=sc.BookingID LEFT JOIN dbo.TblClient bc WITH(HOLDLOCK) ON bc.ClientID=b.ClientID LEFT JOIN dbo.TblBookingHold h WITH(HOLDLOCK) ON h.HoldKey=sc.HoldToken
   WHERE sc.BranchID IN(1,3) OR e.TenantId=@tenant OR b.BranchID IN(1,3) OR h.BranchID IN(1,3) ORDER BY sc.ClaimID`)).recordset;
  type Queue={QueueTicketID:number;BranchID:number;EmpID:number;EmpTenant:string;EmpActive:boolean;ClientTenant:string|null;ClientID:number|null;BookingID:number|null;Status:string;DurationMinutes:number;EstimatedStartTime:Date;ServiceStartedAt:Date|null;
      BBranch:number|null;BEmp:number|null;BClient:number|null;BStatus:string|null;BQueue:number|null;InvoiceCount:number};
  const queues=(await request().query<Queue>(`SELECT TOP(251) q.QueueTicketID,q.BranchID,q.EmpID,e.TenantId EmpTenant,e.isActive EmpActive,c.TenantId ClientTenant,q.ClientID,q.BookingID,q.Status,q.DurationMinutes,q.EstimatedStartTime,q.ServiceStartedAt,
    b.BranchID BBranch,b.AssignedEmpID BEmp,b.ClientID BClient,b.Status BStatus,b.QueueTicketID BQueue,
    (SELECT COUNT(*) FROM dbo.TblinvServHead ih WITH(HOLDLOCK) WHERE ih.invID=b.ConvertedInvID AND ih.invType=b.ConvertedInvType AND ih.BranchID=b.BranchID AND ih.ClientID=b.ClientID) InvoiceCount
    FROM dbo.QueueTickets q WITH(HOLDLOCK) LEFT JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=q.EmpID LEFT JOIN dbo.TblClient c WITH(HOLDLOCK) ON c.ClientID=q.ClientID LEFT JOIN dbo.Bookings b WITH(HOLDLOCK) ON b.BookingID=q.BookingID
    WHERE q.Status IN(N'waiting',N'called',N'arrived',N'in_service') AND (q.BranchID IN(1,3) OR e.TenantId=@tenant OR c.TenantId=@tenant OR b.BranchID IN(1,3)) ORDER BY q.QueueTicketID`)).recordset;
  type Addon={BookingID:number;BranchID:number;EmpID:number;EmpTenant:string;EmpActive:boolean;TenantId:string;OriginalEmpID:number;BBranch:number|null;BEmp:number|null;BStatus:string|null;BClientTenant:string|null;OriginalEmpTenant:string|null;OriginalEmpActive:boolean;StartAtUtc:Date;EndAtUtc:Date;LineBookingId:number|null;LineEmpId:number|null;LineProId:number|null;ProID:number;DurationMinutes:number|null;Qty:number|null};
  const addons=(await request().query<Addon>(`SELECT TOP(251) a.BookingID,a.BranchID,a.AssignedEmpID EmpID,e.TenantId EmpTenant,e.isActive EmpActive,a.TenantId,a.OriginalEmpID,b.BranchID BBranch,b.AssignedEmpID BEmp,b.Status BStatus,bc.TenantId BClientTenant,oe.TenantId OriginalEmpTenant,oe.isActive OriginalEmpActive,a.StartAtUtc,a.EndAtUtc,
    bs.BookingID LineBookingId,bs.EmpID LineEmpId,bs.ProID LineProId,a.ProID,bs.DurationMinutes,bs.Qty
    FROM dbo.TblBookingAddonTransferRequest a WITH(HOLDLOCK) LEFT JOIN dbo.Bookings b WITH(HOLDLOCK) ON b.BookingID=a.BookingID
    LEFT JOIN dbo.TblEmp e WITH(HOLDLOCK) ON e.EmpID=a.AssignedEmpID LEFT JOIN dbo.TblEmp oe WITH(HOLDLOCK) ON oe.EmpID=a.OriginalEmpID LEFT JOIN dbo.TblClient bc WITH(HOLDLOCK) ON bc.ClientID=b.ClientID LEFT JOIN dbo.BookingServices bs WITH(HOLDLOCK) ON bs.BookingServiceID=a.BookingServiceID
    WHERE a.Status=N'assigned' AND (a.EndAtUtc>SYSUTCDATETIME() OR a.EndAtUtc IS NULL) AND (b.Status IS NULL OR b.Status NOT IN(N'cancelled',N'no_show'))
       AND (a.BranchID IN(1,3) OR a.TenantId=CONVERT(nvarchar(100),@tenant) OR e.TenantId=@tenant OR b.BranchID IN(1,3)) ORDER BY a.RequestID`)).recordset;
  if([bookings,holds,queues,addons].some(rows=>rows.length>ROW_CAP)||claims.length>CLAIM_CAP)return incomplete('SOURCE_EVIDENCE_UNPROVEN');
  // Cross-scope structural neighbours are examined only to fail closed. Do not
  // include any outside-pair row counts in a two-branch manager projection.
  if([bookings,holds,queues,addons,claims].some(rows=>rows.some(row=>![1,3].includes(row.BranchID))))return incomplete('SOURCE_EVIDENCE_UNPROVEN');
  // Binding/tenant ownership is an admission gate, not a counter category.
  // Do not disclose even aggregate row counts for corrupt foreign/unknown links.
  const holdPrefix='t:'+tenant+':sc1_';
  const holdOwner=(token:unknown,session:unknown)=>typeof token==='string'&&token.startsWith(holdPrefix)&&/^[0-9a-f]{32}$/.test(token.slice(holdPrefix.length))&&typeof session==='string'&&/^[0-9a-f]{64}$/.test(session)
    ?createHash('sha256').update('cut-scoped-hold-v1\0'+tenant+'\0'+session+'\0'+token).digest('hex'):null;
  if(bookings.some(b=>!validBinding(b,tenant)||!eq(b.ClientTenant,tenant))||
    holds.some(h=>!validBinding(h,tenant)||!holdOwner(h.HoldKey,h.SessionKey))||
    queues.some(q=>!validBinding(q,tenant)||(q.ClientID!==null&&!eq(q.ClientTenant,tenant))||(q.BookingID!==null&&(q.ClientID===null||q.BBranch!==q.BranchID||q.BEmp!==q.EmpID||q.BClient!==q.ClientID||q.BQueue!==q.QueueTicketID)))||
    addons.some(a=>!validBinding(a,tenant)||!eq(a.TenantId,tenant)||!eq(a.BClientTenant,tenant)||!eq(a.OriginalEmpTenant,tenant)||a.OriginalEmpActive!==true||
      a.BBranch!==a.BranchID||a.BEmp!==a.OriginalEmpID||a.EmpID===a.OriginalEmpID||a.LineBookingId!==a.BookingID||a.LineEmpId!==a.EmpID||a.LineProId!==a.ProID))return incomplete('SOURCE_EVIDENCE_UNPROVEN');
  for(const c of claims){
    if(!validBinding(c,tenant))return incomplete('SOURCE_EVIDENCE_UNPROVEN');
    if(c.ClaimType==='BOOKING'){
      if(c.BookingID===null||c.HoldToken!==null||c.BBranch!==c.BranchID||c.BEmp!==c.EmpID||!eq(c.BClientTenant,tenant)||(c.OwnerKey!==null&&(typeof c.OwnerKey!=='string'||!/^[0-9a-f]{64}$/.test(c.OwnerKey))))return incomplete('SOURCE_EVIDENCE_UNPROVEN');
    }else if(c.ClaimType==='HOLD'){
      const owner=holdOwner(c.HoldToken,c.HSession);
      if(c.HoldToken===null||c.BookingID!==null||c.HBranch!==c.BranchID||c.HEmp!==c.EmpID||!owner||c.OwnerKey!==owner||!Number.isFinite(ms(c.HExpires))||ms(c.ExpiresAtUtc)!==ms(c.HExpires))return incomplete('SOURCE_EVIDENCE_UNPROVEN');
    }else return incomplete('SOURCE_EVIDENCE_UNPROVEN');
  }
  const bookingIds=new Set(bookings.map(b=>b.BookingID)),activeHoldTokens=new Set(holds.filter(h=>ms(h.ExpiresAt)>now).map(h=>h.HoldKey));
  const byBooking=new Map<number,Claim[]>(),byHold=new Map<string,Claim[]>();
  for(const c of claims){
   if(c.ClaimType==='BOOKING'&&c.BookingID!==null){const list=byBooking.get(c.BookingID)??[];list.push(c);byBooking.set(c.BookingID,list);if(!bookingIds.has(c.BookingID))counters.orphanClaims++;}
   else if(c.ClaimType==='HOLD'&&c.HoldToken!==null){const list=byHold.get(c.HoldToken)??[];list.push(c);byHold.set(c.HoldToken,list);if(!activeHoldTokens.has(c.HoldToken))counters.orphanClaims++;}
   else counters.orphanClaims++;
  }
  const intervals:Interval[]=[];
  counters.activeBookings=bookings.length;
  for(const b of bookings){
   const interval=readScopedCanonicalBookingInterval(b),own=byBooking.get(b.BookingID)??[];
   if(!validBinding(b,tenant)||!eq(b.ClientTenant,tenant)||b.ConvertedInvID!==null||b.ConvertedInvType!==null||!interval||
      !exactSlots(own,b.EmpID,b.BranchID,interval.startMs,interval.endMs,c=>c.ClaimType==='BOOKING'&&c.HoldToken===null&&c.ExpiresAtUtc===null&&c.OwnerKey===own[0]?.OwnerKey))counters.bookingClaimMismatches++;
   if(interval)intervals.push({emp:b.EmpID,start:interval.startMs,end:interval.endMs,kind:'booking',bookingId:b.BookingID});
  }
  counters.activeHolds=holds.length;
  for(const h of holds){
   const exp=ms(h.ExpiresAt),start=ms(h.StartAt),end=ms(h.EndAt);
   if(exp<=now){counters.expiredActiveHolds++;continue;}
   const owner=typeof h.SessionKey==='string'&&/^[0-9a-f]{64}$/.test(h.SessionKey)&&typeof h.HoldKey==='string'&&h.HoldKey.startsWith('t:'+tenant+':sc1_')&&/^[0-9a-f]{32}$/.test(h.HoldKey.slice(('t:'+tenant+':sc1_').length))
      ?createHash('sha256').update('cut-scoped-hold-v1\0'+tenant+'\0'+h.SessionKey+'\0'+h.HoldKey).digest('hex'):null;
   if(!validBinding(h,tenant)||!Number.isFinite(exp)||!owner||!exactSlots(byHold.get(h.HoldKey)??[],h.EmpID,h.BranchID,start,end,c=>c.ClaimType==='HOLD'&&c.BookingID===null&&c.OwnerKey===owner&&ms(c.ExpiresAtUtc)===exp))counters.holdClaimMismatches++;
   if(Number.isFinite(start)&&Number.isFinite(end)&&end>start)intervals.push({emp:h.EmpID,start,end,kind:'hold',bookingId:null});
  }
  counters.activeQueues=queues.length;
  for(const q of queues){
   const start=q.Status==='in_service'?ms(q.ServiceStartedAt):ms(q.EstimatedStartTime),end=start+q.DurationMinutes*60000;
   const link=q.BookingID===null||(q.BBranch===q.BranchID&&q.BEmp===q.EmpID&&q.BClient===q.ClientID&&q.BQueue===q.QueueTicketID&&
    (bookingIds.has(q.BookingID)||(q.Status==='in_service'&&q.BStatus==='completed'&&q.InvoiceCount===1)));
   if(!validBinding(q,tenant)||(q.ClientID!==null&&!eq(q.ClientTenant,tenant))||!link||!positive(q.DurationMinutes)||q.DurationMinutes>1440||!Number.isFinite(start)||end<=now)counters.queueTimingMismatches++;
   if(Number.isFinite(start)&&Number.isFinite(end)&&end>start)intervals.push({emp:q.EmpID,start,end,kind:'queue',bookingId:q.BookingID});
  }
  counters.assignedAddons=addons.length;
  for(const a of addons){
   const start=ms(a.StartAtUtc),end=ms(a.EndAtUtc);
   if(!validBinding(a,tenant)||!eq(a.TenantId,tenant)||a.BBranch!==a.BranchID||a.BEmp!==a.OriginalEmpID||
    a.EmpID===a.OriginalEmpID||a.LineBookingId!==a.BookingID||a.LineEmpId!==a.EmpID||a.LineProId!==a.ProID||
    !positive(a.DurationMinutes)||!positive(a.Qty)||!Number.isFinite(start)||!Number.isFinite(end)||end-start!==Number(a.DurationMinutes)*Number(a.Qty)*60000)counters.addonTimingMismatches++;
   if(Number.isFinite(start)&&Number.isFinite(end)&&end>start)intervals.push({emp:a.EmpID,start,end,kind:'addon',bookingId:a.BookingID});
  }
  // At most 1,000 intervals, bounded pair scan. A linked queue and its original
  // booking legitimately coexist; everything else overlapping same employee blocks.
  for(let i=0;i<intervals.length;i++)for(let j=i+1;j<intervals.length;j++){
   const a=intervals[i],b=intervals[j];if(a.emp!==b.emp||a.start>=b.end||b.start>=a.end)continue;
   if(a.bookingId!==null&&a.bookingId===b.bookingId&&((a.kind==='booking'&&b.kind==='queue')||(a.kind==='queue'&&b.kind==='booking')))continue;
   counters.conflictingIntervals++;
  }
  if(Date.now()>deadline)return incomplete('SOURCE_EVIDENCE_UNPROVEN');
  const ready=counters.bookingClaimMismatches===0&&counters.holdClaimMismatches===0&&counters.expiredActiveHolds===0&&counters.orphanClaims===0&&counters.queueTimingMismatches===0&&counters.addonTimingMismatches===0&&counters.conflictingIntervals===0;
  return {...counters,scopeVerified,complete:true,ready,incompleteReason:'NONE'};
 }catch(error){return incomplete(scopeVerified?'SOURCE_EVIDENCE_UNPROVEN':reconciliationFailureReason(error,deadline));} // never classify activity-influenced source failures more precisely.
}
