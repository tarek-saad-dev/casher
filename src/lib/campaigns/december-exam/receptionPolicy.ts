/** Exact participant lookup and in-person identity verification only.
 * Existing POS page permissions and admin-only campaign operations remain independent. */
export function decemberReceptionRoleAllowed(
 staff:{tenantId:string;userId:number;roles:readonly string[]},
 tenantId:string|undefined, enabled:string|undefined
):boolean{
 if(enabled!=='true'||!tenantId||staff.tenantId.toLowerCase()!==tenantId.toLowerCase()||!Number.isSafeInteger(staff.userId)||staff.userId<=0)return false;
 const admin=staff.roles.some(r=>r==='admin'||r==='super_admin'||r==='manager');
 if(admin)return true;
 // Preserve the partner-only access boundary, even with an inconsistent mixed assignment.
 if(staff.roles.includes('partner'))return false;
 return staff.roles.some(r=>r==='cashier'||r==='receptionist');
}
