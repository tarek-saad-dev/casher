import 'server-only';
import {getPool,sql} from '@/lib/db';
import {requireBranchOperationAccess,isActiveBranchContext} from '@/lib/branch/context';
import {userCanManageOpsBranchRecord} from '@/lib/branch/opsWriteBranch';
import {cutScopedClaimsModeConfigured,cutScopedClaimsRequested,cutLegacyWriterFenced} from './cutScopedClaimsPolicy';
import {isBusinessDateString,shiftBusinessDate} from '@/lib/booking/domain/BusinessDate';
import {getCairoCalendarDate} from '@/lib/businessDate';
type Identity={UserID:number;TenantId?:string|null};
type Admission={kind:'legacy'}|{kind:'denied'}|{kind:'invalid'}|{kind:'scoped';tenantId:string;branchId:number;userId:number;targetEmpId:number;newStartAt:string;operationalDate:string};
/** Read admission for both actual drag preview and commit; the commit must
 * independently re-prove the actor and all occupancy under its own transaction. */
export async function admitScopedOperationsMove(input:{id:string;bookingId:number;session:Identity;newStartAt:unknown;operationalDate:unknown;targetEmpId:unknown}):Promise<Admission>{
 if(!cutScopedClaimsModeConfigured())return {kind:'legacy'}; // OFF: no new DB/auth work.
 const {bookingId,session}=input;
 if(!Number.isSafeInteger(bookingId)||bookingId<1||String(bookingId)!==input.id)return {kind:'invalid'};
 const db=await getPool();
 const r=await db.request().input('id',sql.Int,bookingId).query<{BranchID:number;AssignedEmpID:number;ClientTenant:string;EmpTenant:string;EmpActive:boolean}>(`
 SELECT b.BranchID,b.AssignedEmpID,c.TenantId ClientTenant,e.TenantId EmpTenant,e.isActive EmpActive FROM dbo.Bookings b
 LEFT JOIN dbo.TblClient c ON c.ClientID=b.ClientID LEFT JOIN dbo.TblEmp e ON e.EmpID=b.AssignedEmpID WHERE b.BookingID=@id`);
 const row=r.recordset[0];if(r.recordset.length!==1||!row)return {kind:'denied'};
 if(!cutLegacyWriterFenced(session.TenantId,row.BranchID)&&!cutLegacyWriterFenced(row.ClientTenant,row.BranchID)&&!cutLegacyWriterFenced(row.EmpTenant,row.BranchID))return {kind:'legacy'};
 if(typeof session.TenantId!=='string'||!cutScopedClaimsRequested(session.TenantId)||![1,3].includes(row.BranchID)||!row.EmpActive||
  String(row.ClientTenant).toLowerCase()!==session.TenantId.toLowerCase()||String(row.EmpTenant).toLowerCase()!==session.TenantId.toLowerCase())return {kind:'denied'};
 const branch=await requireBranchOperationAccess();
 if(!isActiveBranchContext(branch)||branch.userId!==session.UserID||!branch.canOperate||typeof branch.tenantId!=='string'||branch.tenantId.toLowerCase()!==session.TenantId.toLowerCase()||
   !(await userCanManageOpsBranchRecord({tenantId:branch.tenantId,userId:branch.userId,sessionBranchId:branch.branchId,recordBranchId:row.BranchID})))return {kind:'denied'};
 const target=input.targetEmpId===undefined||input.targetEmpId===null?row.AssignedEmpID:input.targetEmpId;
 if(typeof target!=='number'||!Number.isSafeInteger(target)||target<1||typeof input.newStartAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?(?:Z|[+-]\d{2}:\d{2})$/.test(input.newStartAt)||!isBusinessDateString(input.operationalDate))return {kind:'invalid'};
 const actual=new Date(input.newStartAt);
 if(!Number.isFinite(actual.getTime())||actual.getTime()%60000!==0||!([input.operationalDate,shiftBusinessDate(input.operationalDate,1)] as readonly string[]).includes(getCairoCalendarDate(actual)))return {kind:'invalid'};
 const targetProof=await db.request().input('id',sql.Int,target).input('tenant',sql.UniqueIdentifier,branch.tenantId).query<{EmpID:number}>(`SELECT EmpID FROM dbo.TblEmp WHERE EmpID=@id AND TenantId=@tenant AND isActive=1`);
 if(targetProof.recordset.length!==1||targetProof.recordset[0].EmpID!==target)return {kind:'denied'};
 return {kind:'scoped',tenantId:branch.tenantId,branchId:row.BranchID,userId:branch.userId,targetEmpId:target,newStartAt:actual.toISOString(),operationalDate:input.operationalDate};
}
