import fs from 'node:fs';
import path from 'node:path';
import {describe,expect,it} from 'vitest';
import {buildInsertColumns,type QueueTicketsSchema} from '../../../src/lib/queueSchema';

const read=(p:string)=>fs.readFileSync(path.join(process.cwd(),p),'utf8');
function files(root:string):string[]{
  return fs.readdirSync(root,{withFileTypes:true}).flatMap(e=>{
    const full=path.join(root,e.name);
    if(e.isDirectory())return ['__tests__','fixtures','node_modules'].includes(e.name)?[]:files(full);
    return e.isFile()&&/\.(ts|tsx|js|mjs|cjs|sql|py|sh|ps1)$/i.test(e.name)&&!/[.]test[.]/.test(e.name)?[full]:[];
  });
}
describe('queue duration draft safety and source writer inventory',()=>{
  it('reports all direct QueueTickets mutations and potential SQL writer files for independent review',()=>{
    const roots=['src','scripts','db'].filter(p=>fs.existsSync(p));
    const direct:Array<{path:string;verbs:string[]}>=[],potential:string[]=[];
    const target=/\b(?:INSERT\s+(?:INTO\s+)?|UPDATE\s+|MERGE\s+(?:INTO\s+)?|DELETE\s+(?:FROM\s+)?)(?:\[?dbo\]?\s*\.\s*)?\[?QueueTickets\]?(?=\s|[(;])/gi;
    for(const file of roots.flatMap(files)){
      const src=read(file);if(!/QueueTickets/i.test(src))continue;
      const p=file.split(path.sep).join('/');
      const writes=[...src.matchAll(target)].map(m=>m[0].trim().split(/\s/)[0].toUpperCase());
      if(writes.length)direct.push({path:p,verbs:[...new Set(writes)].sort()});
      else if(/\b(?:INSERT|UPDATE|MERGE|DELETE|BULK\s+INSERT)\b/i.test(src))potential.push(p);
    }
    console.log('QUEUE_DURATION_DIRECT_WRITER_INVENTORY '+JSON.stringify(direct.sort((a,b)=>a.path.localeCompare(b.path))));
    console.log('QUEUE_DURATION_POTENTIAL_WRITER_INVENTORY '+JSON.stringify(potential.sort()));
    for(const p of ['src/app/api/queue/route.ts','src/lib/operationsQueueCreateCore.ts','src/app/api/operations/bookings/[id]/arrive/route.ts'])
      expect(direct.find(x=>x.path===p)?.verbs).toContain('INSERT');
  });
  it('reports exact legacy lifecycle endpoint callers and keeps historical duration unmodified',()=>{
    const route='src/app/api/admin/migrate-queue-lifecycle/route.ts';
    const callers=['src','scripts','db'].filter(p=>fs.existsSync(p)).flatMap(files)
      .map(p=>p.split(path.sep).join('/')).filter(p=>p!==route&&read(p).includes('migrate-queue-lifecycle'));
    console.log('QUEUE_LIFECYCLE_ENDPOINT_CALLER_INVENTORY '+JSON.stringify(callers.sort()));
    const admin=read(route),timing=read('src/lib/queue/lifecycleKnownTimingSql.ts');
    expect(admin).toContain('requirePlatformOperator()');expect(admin).toContain('CREATE TABLE dbo.QueueTicketStatusHistory');
    expect(admin).toContain('query(queueLifecycleKnownTimingSql)');
    expect(timing).not.toMatch(/\bDurationMinutes\s*=/i);
    expect(timing).not.toContain('QueueTicketServices');expect(timing).not.toContain('ISNULL(qt.DurationMinutes, 30)');
    expect(timing).toContain('AND qt.DurationMinutes > 0');
  });
  it('canonical legacy route and operations core persist computed durations, never an invented migration value',()=>{
    const legacy=read('src/app/api/queue/route.ts'),core=read('src/lib/operationsQueueCreateCore.ts'),schema=read('src/lib/queueSchema.ts');
    expect(legacy).toContain('const hasDurMin = existingCols.has("DurationMinutes")');
    expect(legacy).toContain('hasDurMin ? ", DurationMinutes" : ""');
    expect(legacy).toContain('insReq.input("durMin", sql.Int, customerDur)');
    expect(core).toContain('const serviceDur = servicePlan.totalDurationMinutes');
    expect(core).toContain("ticketRequest.input('durationMinutes', sql.Int, serviceDur)");
    expect(schema).toContain("columns.push('DurationMinutes')");
    expect(schema).toContain("paramNames.push('@durationMinutes')");
    const fixture:QueueTicketsSchema={hasEstimatedDurationMinutes:false,hasEstimatedEndTime:false,hasEstimatedWaitMinutes:false,hasWaitingCountAtCreation:false,hasCreatedAt:false,hasCreatedTime:false,hasAnnouncedAt:false,hasCalledAt:false,hasUpdatedAt:false,hasClientID:false,hasTicketNumber:false,hasTicketPrefix:false,hasQueueTime:false,hasPriority:false,hasNotes:false,hasSource:false,hasBookingID:false,hasCustomerName:false,hasCustomerPhone:false,hasDurationMinutes:false,hasExpectedStartAt:false,hasExpectedEndAt:false,hasBranchID:false,allColumns:[]};
    const missing=buildInsertColumns(fixture);
    const present=buildInsertColumns({...fixture,hasDurationMinutes:true,allColumns:['durationminutes']});
    expect(missing.columns).not.toContain('DurationMinutes');
    expect(present.paramNames[present.columns.indexOf('DurationMinutes')]).toBe('@durationMinutes');
    const arrive=read('src/app/api/operations/bookings/[id]/arrive/route.ts');
    expect(arrive).toContain("insReq.input('durationMinutes',sql.Int,lockedInterval?.durationMinutes??null)");
    expect(arrive).toContain('FROM dbo.Bookings b WITH (UPDLOCK,HOLDLOCK)');
    const draft=read('db/drvo-migrations/069-queue-ticket-duration/schema.sql');
    expect(draft).toContain('ALTER TABLE dbo.QueueTickets ADD DurationMinutes int NULL');
    expect(draft).not.toMatch(/\b(?:UPDATE|INSERT|DELETE|MERGE)\b/i);
    expect(draft).toContain('c.default_object_id=0');expect(draft).toContain('@@TRANCOUNT=0');expect(draft).toContain('BEGIN TRANSACTION');
  
  });
});
