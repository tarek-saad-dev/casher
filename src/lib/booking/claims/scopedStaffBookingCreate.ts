import 'server-only';
import {createHash} from 'node:crypto';
import type {Transaction} from 'mssql';
import {sql,getPool} from '@/lib/db';
import {isBusinessDateString,isHhmm} from '@/lib/booking/domain/BusinessDate';
import {isUsableCustomerPhone,isValidPhone,normalizePublicBookingPhone} from '@/lib/publicBookingHelpers';
import {cutScopedClaimsRequested} from './cutScopedClaimsPolicy';
import {resolveInternalOpsBookingRequest} from '@/lib/booking/internalOpsBookingRequest';
import {NextResponse} from 'next/server';
import {buildStaffActorContext,buildSchedulingPortHooksForActor} from '@/lib/bookingSchedulingComposition';
import {createBooking} from '@/apps/booking/public';

const deny=()=>Error('SCOPED_STAFF_CREATE_UNPROVEN');
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0&&n<=2147483647;
const leads=['phone','whatsapp','website','admin','walk_in'] as const;
type Lead=typeof leads[number];
type Shape={clientId:number;empId:number;date:string;time:string;dayOffset:0|1;serviceIds:number[];requestKey:string;expectedEndTime:string|null;leadSource:Lead;notes:string|null};
/** A narrow compatible legacy shape. No nearest barber guessing, pending->confirmed
 * conversion, client creation, overrides, multi-employee or quantity guessing. */
export function parseScopedLegacyStaffCreate(body:Record<string,unknown>,key:string|null):Shape|null{
 const {clientId,empId,bookingDate,startTime,endTime,services,status}=body;
 if(!positive(clientId)||!positive(empId)||typeof bookingDate!=='string'||!isBusinessDateString(bookingDate)||
   typeof startTime!=='string'||!isHhmm(startTime)||status!=='confirmed'||!Array.isArray(services)||services.length<1||services.length>20||
   typeof key!=='string'||!key.trim()||key.trim().length>128)return null;
 const offset=body.dayOffset===0||body.dayOffset===1?body.dayOffset:body.dayOffset==null&&Number(startTime.slice(0,2))>=5?0:null;
 if(offset===null||endTime!=null&&(typeof endTime!=='string'||!isHhmm(endTime)))return null;
 const ids:number[]=[];
 for(const raw of services){
  if(!raw||typeof raw!=='object')return null;const line=raw as Record<string,unknown>;
  if(!positive(line.proId)||(line.empId!=null&&line.empId!==empId)||(line.qty!=null&&line.qty!==1)||
    line.price!=null||line.durationMinutes!=null||(line.notes!=null&&line.notes!==''))return null;
  ids.push(line.proId);
 }
 if(new Set(ids).size!==ids.length)return null;
 const source=body.source??'phone';if(typeof source!=='string'||!leads.includes(source as Lead)||
   body.notes!=null&&(typeof body.notes!=='string'||body.notes.length>500))return null;
 return {clientId,empId,date:bookingDate,time:startTime,dayOffset:offset,serviceIds:ids,requestKey:key.trim(),expectedEndTime:typeof endTime==='string'?endTime:null,leadSource:source as Lead,notes:typeof body.notes==='string'?body.notes:null};
}
/** Same transaction as the canonical booking insert. Never upsert another matching phone. */
export async function lockScopedExistingClientInTx(tx:Transaction,input:{clientId:number;tenantId:string;name:string;phone:string}):Promise<number>{
 if(!positive(input.clientId))throw deny();
 const result=await tx.request().input('id',sql.Int,input.clientId).input('tenant',sql.UniqueIdentifier,input.tenantId)
  .query<{ClientID:number;Name:string;Mobile:string|null}>(`SELECT ClientID,Name,Mobile FROM dbo.TblClient WITH(UPDLOCK,HOLDLOCK) WHERE ClientID=@id AND TenantId=@tenant`);
 const row=result.recordset[0];if(result.recordset.length!==1||!row||row.ClientID!==input.clientId||
   String(row.Name??'').trim()!==input.name||normalizePublicBookingPhone(row.Mobile??'')!==input.phone)throw deny();
 return row.ClientID;
}
/** Existing authenticated staff composition, not a synthetic public request or a legacy insert. */
export async function createScopedLegacyStaffBooking(input:{body:Record<string,unknown>;requestKey:string|null;tenantId:string;branchId:number;branchCode:string;userId:number}){
 if(!cutScopedClaimsRequested(input.tenantId)||![1,3].includes(input.branchId)||!positive(input.userId))throw deny();
 const shape=parseScopedLegacyStaffCreate(input.body,input.requestKey);if(!shape)throw deny();
 const internal=await resolveInternalOpsBookingRequest({empId:shape.empId,date:shape.date,branchId:input.branchId},'operations');
 if(internal instanceof NextResponse||internal.auth.userId!==input.userId||internal.auth.canOperate!==true||
   internal.auth.tenantId?.toLowerCase()!==input.tenantId.toLowerCase()||internal.branchCode.toUpperCase()!==input.branchCode.toUpperCase())throw deny();
 const pool=await getPool();
 const customer=await pool.request().input('id',sql.Int,shape.clientId).input('tenant',sql.UniqueIdentifier,input.tenantId)
   .query<{Name:string;Mobile:string|null}>(`SELECT Name,Mobile FROM dbo.TblClient WHERE ClientID=@id AND TenantId=@tenant`);
 const row=customer.recordset[0];if(customer.recordset.length!==1||!row)throw deny();
 const name=String(row.Name??'').trim(),phone=normalizePublicBookingPhone(row.Mobile??'');
 if(name.length<2||name.length>80||!phone||!isValidPhone(phone)||!isUsableCustomerPhone(phone))throw deny();
 const actor=await buildStaffActorContext(input.userId,input.tenantId);
 const hooks=await buildSchedulingPortHooksForActor(actor);
 // Namespace this bridge apart from public/create command keys, then the app
 // canonical wrapper separately scopes it to the authoritative tenant.
 const requestKey='legacy-staff:'+createHash('sha256').update(String(input.userId)+'\0'+shape.requestKey).digest('hex');
 const result=await createBooking({tenantId:input.tenantId,schedulingPortHooks:hooks,branchCode:internal.branchCode,date:shape.date,time:shape.time,
  dayOffset:shape.dayOffset,serviceIds:shape.serviceIds,empId:shape.empId,mode:'specific_barber',customer:{name,phone},notes:shape.notes,
  clientRequestId:requestKey,purpose:'internal_preview',auth:internal.auth,bookingSource:'operations',leadSource:shape.leadSource,
  expectedTenantId:input.tenantId,staffLegacyExistingClientId:shape.clientId,staffLegacyExpectedEndTime:shape.expectedEndTime});
 const bookingId=Number(result.body.booking.id);if(!positive(bookingId))throw deny();
 return {bookingId,idempotentReplay:result.body.meta.idempotentReplay};
}
