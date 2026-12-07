import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const EMPLOYEE_SESSION_TTL_SECONDS = 8 * 60 * 60;
export function createTemporaryEmployeePassword(): string {
  return randomBytes(18).toString('base64url');
}

/** Bind a session to the stored credential without putting the hash in the cookie. */
export function employeeCredentialBinding(secret:string, accountId:number, passwordHash:string):string {
  return createHmac('sha256',secret).update('employee-credential-v1:'+JSON.stringify([accountId,passwordHash])).digest('base64url');
}

export function employeeCredentialCurrent(input:{
  binding?:string;
  accountId:number;
  expires:number;
  passwordHash:string;
  updatedAt:Date|string|null;
  createdAt?:Date|string|null;
},secret:string):boolean {
  if(!input.passwordHash)return false;
  if(input.binding!==undefined){
    if(typeof input.binding!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(input.binding))return false;
    const expected=employeeCredentialBinding(secret,input.accountId,input.passwordHash);
    return timingSafeEqual(Buffer.from(input.binding,'ascii'),Buffer.from(expected,'ascii'));
  }
  // Compatibility during the existing eight-hour cookie lifetime. Any account
  // update at/after the old cookie's issue second conservatively invalidates it.
  // Original schema leaves UpdatedAt null for accounts that have never been changed.
  // Use CreatedAt only for those untouched accounts; never replace an invalid update date.
  const lastCredentialWrite=input.updatedAt??input.createdAt;
  if(lastCredentialWrite==null)return false;
  const writtenAt=new Date(lastCredentialWrite).getTime();
  return Number.isFinite(writtenAt)&&writtenAt<(input.expires-EMPLOYEE_SESSION_TTL_SECONDS)*1000;
}
