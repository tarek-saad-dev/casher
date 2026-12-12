import type {NextRequest} from 'next/server';

// Bound bytes independently of a supplied Content-Length before parsing JSON.
export async function readRewardRequestJson(req:NextRequest):Promise<unknown>{
  const type=req.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const length=req.headers.get('content-length');
  if(type!=='application/json'||!req.body||
     (length!==null&&(!/^\d+$/.test(length)||Number(length)>1024)))throw Error('INVALID_REQUEST');
  const reader=req.body.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0,raw='';
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>1024){await reader.cancel();throw Error('INVALID_REQUEST');}
      raw+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(raw+decoder.decode());
  }finally{reader.releaseLock();}
}
