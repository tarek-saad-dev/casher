/** Loopback-only, in-memory provider emulator; never sends WhatsApp messages. */
import { createServer } from 'node:http';
import { randomBytes,randomInt,randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { OWNER_CONTACT_PURPOSE } from '../../src/lib/auth/staffOwnerContact';
import { OWNER_RESET_PURPOSE } from '../../src/lib/auth/staffOwnerPasswordReset';

export async function startOwnerOtpHttpFixture(purpose:typeof OWNER_CONTACT_PURPOSE|typeof OWNER_RESET_PURPOSE=OWNER_CONTACT_PURPOSE){
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.CI!=='true'||process.env.STAFF_EPOCH_DISPOSABLE_SQL!=='1')throw new Error('OWNER_OTP_FIXTURE_REFUSED');
  const key=randomBytes(32).toString('hex'), code=randomInt(0,1000000).toString().padStart(6,'0');
  type Challenge={challengeId:string;phone:string;expires:number;used:boolean;attempts:number};
  const requests=new Map<string,Challenge>(),challenges=new Map<string,Challenge>();
  let deliveries=0, fault:'unknown'|'rate'|'wrong_purpose'|null=null;
  const server=createServer(async(req,res)=>{
    const respond=(status:number,data:object)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
    try{
      if(req.method!=='POST'||req.headers.authorization!=='Bearer '+key)return respond(403,{});
      let raw='';for await(const chunk of req){raw+=String(chunk);if(raw.length>4096)return respond(400,{});}
      const data=JSON.parse(raw);
      if(!data||data.purpose!==purpose||typeof data.phone!=='string'||!/^201[0125]\d{8}$/.test(data.phone))return respond(403,{});
      if(req.url==='/api/external/v1/otp/send'){
        if(fault){const f=fault;fault=null;
          if(f==='unknown')return respond(202,{status:'UNKNOWN'});
          if(f==='rate')return respond(429,{});
          return respond(200,{status:'SENT',purpose:'SIGNUP',phoneNormalized:data.phone,challengeId:randomUUID(),expiresAtUtc:new Date(Date.now()+240000).toISOString()});
        }
        if(typeof data.requestId!=='string')return respond(400,{});
        let c=requests.get(data.requestId);
        if(c&&(c.phone!==data.phone||c.used||c.expires<=Date.now()))return respond(409,{});
        const replay=!!c;
        if(!c){c={challengeId:randomUUID(),phone:data.phone,expires:Date.now()+240000,used:false,attempts:0};
          requests.set(data.requestId,c);challenges.set(c.challengeId,c);deliveries++;}
        return respond(200,{status:'SENT',purpose,phoneNormalized:c.phone,challengeId:c.challengeId,expiresAtUtc:new Date(c.expires).toISOString(),resendAfterSec:60,idempotentReplay:replay});
      }
      if(req.url==='/api/external/v1/otp/verify'){
        const c=challenges.get(data.challengeId);
        if(!c||c.phone!==data.phone||c.used||c.attempts>=5)return respond(400,{});
        if(c.expires<=Date.now())return respond(410,{});
        if(data.code!==code){c.attempts++;return respond(400,{});}
        c.used=true;return respond(200,{verified:true,phoneNormalized:c.phone,purpose,challengeId:c.challengeId});
      }
      return respond(404,{});
    }catch{return respond(400,{});}
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {baseUrl:'http://127.0.0.1:'+(server.address() as AddressInfo).port,apiKey:key,code,
    deliveries:()=>deliveries, fault:(value:typeof fault)=>{fault=value;},
    expire:(id:string)=>{const c=challenges.get(id);if(c)c.expires=Date.now()-1;},
    close:()=>new Promise<void>((resolve,reject)=>{server.close(err=>err?reject(err):resolve());server.closeAllConnections();})};
}
