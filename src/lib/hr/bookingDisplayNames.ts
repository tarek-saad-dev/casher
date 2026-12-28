import type { ConnectionPool } from 'mssql';
export async function bookingDisplayNameColumns(db:ConnectionPool):Promise<{ar:boolean;en:boolean}>{
 const r=await db.request().query(`SELECT name FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.TblEmp')
   AND name IN(N'BookingDisplayNameAr',N'EmpNameEn') AND system_type_id=231 AND max_length=400 AND is_nullable=1 AND is_computed=0`);
 const names=new Set((r.recordset??[]).map((row:{name:string})=>row.name));
 return {ar:names.has('BookingDisplayNameAr'),en:names.has('EmpNameEn')};
}
/** Optional bounded public label; undefined means invalid, null means clear. */
export function normalizeBookingDisplayName(value:unknown):string|null|undefined{
 if(value===null)return null;
 if(typeof value!=='string'||/[\u0000-\u001f\u007f]/.test(value))return undefined;
 const name=value.trim();return name.length>200?undefined:name||null;
}
export function bookingDisplayNameArSelect(ready:boolean,alias?:'e'):string{
 return ready?`${alias?'e.':''}BookingDisplayNameAr`:'CAST(NULL AS NVARCHAR(200)) AS BookingDisplayNameAr';
}
export function resolveBookingDisplayNameAr(value:unknown,canonical:string):string{
 return normalizeBookingDisplayName(value)||canonical;
}
