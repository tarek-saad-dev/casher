import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { isAuthResult, requireAdmin } from '@/lib/api-auth';
import { getCloudinary } from '@/lib/cloudinary';
import { LOOKBOOK_MAX_ENTRIES, LOOKBOOK_MAX_IMAGE_BYTES, LookbookInputError, validEntryId, validateCopy } from '@/lib/lookbook/contract';
import { insertLookbook, listLookbook, LookbookConflict, updateLookbook } from '@/lib/lookbook/repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (body: unknown, status=200) => NextResponse.json(body, {status,headers:{'Cache-Control':'no-store'}});
const enabled = () => process.env.CUT_LOOKBOOK_ENABLED === '1';
function sameSite(req: NextRequest) { return req.headers.get('sec-fetch-site') !== 'cross-site'; }
function isImage(buffer: Buffer, type: string) {
  if(type==='image/jpeg') return buffer.length>=3 && buffer[0]===0xff && buffer[1]===0xd8 && buffer[2]===0xff;
  if(type==='image/png') return buffer.length>=8 && buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(type==='image/webp') return buffer.length>=12 && buffer.toString('ascii',0,4)==='RIFF' && buffer.toString('ascii',8,12)==='WEBP';
  return false;
}
export async function GET() {
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return auth;
  if(!enabled()) return reply({error:'Lookbook not enabled'},503);
  try { return reply({entries:await listLookbook(auth.tenantId)}); }
  catch { return reply({error:'Unable to load Lookbook'},503); }
}
export async function POST(req: NextRequest) {
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return auth;
  if(!enabled())return reply({error:'Lookbook not enabled'},503);
  const bytes=Number(req.headers.get('content-length'));
  if(!sameSite(req)|| !req.headers.get('content-type')?.startsWith('multipart/form-data'))return reply({error:'Invalid request'},415);
  if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>LOOKBOOK_MAX_IMAGE_BYTES+65536)return reply({error:'Invalid upload size'},413);
  try {
    const form=await req.formData();
    if(form.get('approved')!=='true')return reply({error:'Image publication permission required'},400);
    const file=form.get('image');
    if(!(file instanceof File)||file.size<=0||file.size>LOOKBOOK_MAX_IMAGE_BYTES)return reply({error:'Invalid image size'},400);
    const buffer=Buffer.from(await file.arrayBuffer());
    if(!isImage(buffer,file.type))return reply({error:'Use JPEG, PNG or WebP'},400);
    const copy=validateCopy(JSON.parse(String(form.get('copy')??'')));
    // Do not upload anything until the database/store is available and below the cap.
    if((await listLookbook(auth.tenantId)).length>=LOOKBOOK_MAX_ENTRIES)return reply({error:'Gallery limit reached'},409);
    const id=randomUUID();
    const publicId='cut-lookbook/'+auth.tenantId+'/'+id;
    const cloud=getCloudinary();
    const image=await new Promise<{url:string;publicId:string}>((resolve,reject)=>{
      const stream=cloud.uploader.upload_stream({public_id:publicId,resource_type:'image',overwrite:false,transformation:[{width:1200,height:1200,crop:'limit',quality:'auto:good'}]},(error,result)=>{
        if(error||!result?.secure_url||result.public_id!==publicId){reject(new Error('Image upload failed'));return;}
        resolve({url:result.secure_url,publicId:result.public_id});
      });stream.end(buffer);
    });
    // An uncertain SQL response must not cause automatic deletion of a possibly committed asset.
    const entry=await insertLookbook(auth.tenantId,auth.userId,id,copy,image);
    return reply({entry},201);
  } catch(error) {
    if(error instanceof LookbookInputError||error instanceof SyntaxError)return reply({error:'Invalid gallery content'},400);
    return reply({error:'Unable to save image. Refresh gallery before retrying.'},503);
  }
}
export async function PUT(req: NextRequest) {
  const auth=await requireAdmin();
  if(!isAuthResult(auth))return auth;
  if(!enabled())return reply({error:'Lookbook not enabled'},503);
  if(!sameSite(req)||!req.headers.get('content-type')?.startsWith('application/json'))return reply({error:'Invalid request'},415);
  const bytes=Number(req.headers.get('content-length'));
  if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>16384)return reply({error:'Invalid request size'},413);
  try {
    const parsed:unknown=await req.json();
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))return reply({error:'Invalid request'},400);
    const body=parsed as Record<string,unknown>;
    if(Object.keys(body).some(k=>!['id','expectedRevision','copy'].includes(k))||!validEntryId(body.id)||typeof body.expectedRevision!=='number'||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<1)return reply({error:'Invalid revision or entry'},400);
    const entry=await updateLookbook(auth.tenantId,auth.userId,body.id,body.expectedRevision,validateCopy(body.copy));
    return reply({entry});
  }catch(error){
    if(error instanceof LookbookConflict)return reply({error:'Content changed or unavailable. Refresh and try again.'},409);
    if(error instanceof LookbookInputError||error instanceof SyntaxError)return reply({error:'Invalid gallery content'},400);
    return reply({error:'Unable to update gallery'},503);
  }
}
