import 'server-only';
import {NextResponse} from 'next/server';
import {authenticate,isAuthResult,type AuthResult} from '@/lib/api-auth';
import {decemberReceptionRoleAllowed} from './receptionPolicy';

// Retained as a legacy pure helper; campaign authorization no longer uses static user IDs.
export function receptionAllowed(userId:number,raw:string|undefined){
 return (raw||'').split(',').map(s=>s.trim()).some(s=>/^\d+$/.test(s)&&Number(s)===userId&&userId>0);
}

export async function requireDecemberReception():Promise<AuthResult|NextResponse>{
 const staff=await authenticate();if(!isAuthResult(staff))return staff;
 if(!decemberReceptionRoleAllowed(staff,process.env.DECEMBER_EXAM_TENANT_ID,process.env.DECEMBER_EXAM_STAFF_ENABLED))
  return NextResponse.json({ok:false,code:'RECEPTION_ACCESS_REQUIRED'},{status:403});
 return staff;
}
