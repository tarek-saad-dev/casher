// Bound untrusted login input before database lookup or password hashing.
export const MAX_LOGIN_BODY_BYTES = 16 * 1024;
export type LoginInput = { loginName: string; password: string };
export type LoginInputResult = { ok:true; input:LoginInput } | { ok:false; status:400|403|413|415; code:string };

export async function readLoginInput(req:Request):Promise<LoginInputResult>{
  if(req.headers.get('sec-fetch-site')==='cross-site')return {ok:false,status:403,code:'CROSS_SITE_LOGIN'};
  if(req.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')
    return {ok:false,status:415,code:'INVALID_CONTENT_TYPE'};
  const size=req.headers.get('content-length');
  if(size!==null&&Number(size)>MAX_LOGIN_BODY_BYTES)return {ok:false,status:413,code:'LOGIN_BODY_TOO_LARGE'};
  if(!req.body)return {ok:false,status:400,code:'INVALID_JSON'};
  const reader=req.body.getReader();
  let length=0;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let json='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>MAX_LOGIN_BODY_BYTES){
        // Do not wait for the caller to finish streaming an oversized body.
        void reader.cancel().catch(()=>{});
        return {ok:false,status:413,code:'LOGIN_BODY_TOO_LARGE'};
      }
      json+=decoder.decode(value,{stream:true});
    }
    json+=decoder.decode();
    const body:unknown=JSON.parse(json);
    if(!body||typeof body!=='object'||Array.isArray(body))return {ok:false,status:400,code:'INVALID_JSON'};
    const x=body as Record<string,unknown>;
    if((x.loginName!=null&&typeof x.loginName!=='string')||(x.password!=null&&typeof x.password!=='string'))return {ok:false,status:400,code:'INVALID_CREDENTIAL_FIELDS'};
    // Retain existing whitespace semantics for legacy accounts.
    const loginName=(typeof x.loginName==='string'?x.loginName:'').trim();
    const password=(typeof x.password==='string'?x.password:'').trim();
    if(!loginName||!password)return {ok:false,status:400,code:'MISSING_CREDENTIALS'};
    if(loginName.length>256||password.length>1024)return {ok:false,status:400,code:'INVALID_CREDENTIAL_FIELDS'};
    return {ok:true,input:{loginName,password}};
  }catch{return {ok:false,status:400,code:'INVALID_JSON'};}
  finally{reader.releaseLock();}
}
