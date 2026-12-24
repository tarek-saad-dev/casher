import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';

const f=vi.hoisted(()=>({ role:'manager', partner:false, grant:true, active:4, foreign:false, schema:true, reads:[] as string[], params:{} as Record<string,unknown> }));
const tenant='abc00000-0000-4000-8000-000000000001';
vi.mock('@/lib/api-auth',()=>({isAuthResult:()=>true,requirePageAccess:async()=>({userId:1,tenantId:tenant,activeBranchId:f.active,roles:[f.role],isPartnerOnly:f.partner})}));
vi.mock('@/lib/branch',()=>({isActiveBranchContext:()=>true,requireActiveBranchContext:async()=>({branchId:4,canViewReports:true})}));
vi.mock('@/lib/branch/repository',()=>({listUserValidBranchAccess:async()=>[{branchId:4,canViewReports:f.grant}]}));
vi.mock('@/platform/masterData/tenantScope',()=>({tenantIdForBranchContext:async()=>f.foreign?'abc00000-0000-4000-8000-000000000002':tenant}));
vi.mock('@/lib/db',()=>({sql:{Int:'int',UniqueIdentifier:'uuid',DateTime2:'date'},getPool:async()=>({request:()=>{
  const q={input:(n:string,_t:string,v:unknown)=>{f.params[n]=v;return q;},query:async(s:string)=>{
    f.reads.push(s);
    return {recordset:s.includes('OBJECT_ID') ? [{id:f.schema?1:null}] : [{
      eventId:'test',invoiceId:19,invoiceType:'مبيعات',recordedCount:'1',originalBranchId:4,occurredAt:'2026-12-23T06:00:00Z',
      disposition:'edit',reasonCode:'user_correction',actorDisplayName:'Synthetic Manager',
      beforeTotal:500,afterTotal:550,OldData:'PRIVATE',Reason:'PRIVATE',clientName:'PRIVATE',
    }]};
  }};
  return q;
}})}));
import { GET } from './route';
const req=(query='expectedBranchId=4&day=2026-12-23')=>new NextRequest('http://local/api/treasury/invoice-correction-audit?'+query);
beforeEach(()=>Object.assign(f,{role:'manager',partner:false,grant:true,active:4,foreign:false,schema:true,reads:[],params:{}}));

it.each(['cashier','accountant','partner','grant','branch','tenant'])('denies %s without event SQL',async (which)=>{
  if(which==='cashier'||which==='accountant')f.role=which;
  if(which==='partner')f.partner=true;
  if(which==='grant')f.grant=false;
  if(which==='branch')f.active=7;
  if(which==='tenant')f.foreign=true;
  expect((await GET(req())).status).toBe(403);
  expect(f.reads).toHaveLength(0);
});
it('denies repeated or unexpected branch assertion without SQL',async()=>{
  expect((await GET(req('expectedBranchId=4&expectedBranchId=7&day=2026-12-23'))).status).toBe(403);
  expect(f.reads).toHaveLength(0);
});
it('reports schema missing as unavailable rather than zero events',async()=>{
  f.schema=false;
  expect(await (await GET(req())).json()).toEqual({status:'unavailable'});
  expect(f.reads).toHaveLength(1);
});
it('returns numeric summary and authorized actor with explicit redaction',async()=>{
  const result=await GET(req());
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  const json=await result.json();
  expect(json).toMatchObject({recordedCount:1,truncated:false,coverage:{kind:'recorded-events-only',invoiceTypes:['مبيعات'],allInvoiceTypesCovered:false,historyBeforeWriterActivationCovered:false}});
  expect(json.rows[0]).toMatchObject({invoiceId:19,invoiceType:'مبيعات',actorDisplayName:'Synthetic Manager',beforeTotal:500,afterTotal:550,risk:'MEDIUM'});
  expect(JSON.stringify(json)).not.toContain('PRIVATE');
  expect(f.params).toMatchObject({tenantId:tenant,branchId:4,fromUtc:new Date('2026-12-22T22:00:00Z')});
});
