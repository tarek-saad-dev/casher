#!/usr/bin/env npx tsx
/** Manual accounting schema gate. Not invoked by application deployment. */
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import Module from 'node:module';
import dotenv from 'dotenv';
import {ACCOUNTING_DDL_PATHS,ACCOUNTING_CHECK_PATHS,loadAccountingBundle,planAccountingBundle,applyAccountingBundle,validateBundleApproval} from './casher-accounting-bundle-core';

function parse(argv:string[]){
 const allowed=new Set(['mode','approved-sha','approved-manifest-digest','approved-plan-digest','approval-ref','backup-reference','restore-verified-reference']);
 const args=new Map<string,string>();
 for(const arg of argv){const match=/^--([a-z-]+)=(.+)$/.exec(arg);if(!match||!allowed.has(match[1])||args.has(match[1]))throw Error('Invalid or duplicate accounting bundle option');args.set(match[1],match[2]);}
 return args;
}
const root=path.resolve(__dirname,'../..');
function git(...args:string[]){return execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
async function main(){
 const args=parse(process.argv.slice(2)),mode=args.get('mode');
 if(mode!=='plan'&&mode!=='apply')throw Error('--mode=plan or apply required');
 const sha=args.get('approved-sha')??'',source=process.env.SOURCE_COMMIT_SHA??'';
 if(!/^[a-f0-9]{40}$/i.test(sha)||source.toLowerCase()!==sha.toLowerCase()||git('rev-parse','HEAD').toLowerCase()!==sha.toLowerCase())throw Error('Exact checked-out SHA and SOURCE_COMMIT_SHA must match --approved-sha');
 const guarded=[...ACCOUNTING_DDL_PATHS,...ACCOUNTING_CHECK_PATHS,'scripts/drvo/casher-accounting-bundle.ts','scripts/drvo/casher-accounting-bundle-core.ts'];
 git('ls-files','--error-unmatch','--',...guarded);
 if(git('status','--porcelain','--untracked-files=all')!=='')throw Error('Accounting bundle scripts differ from reviewed commit');
 const bundle=loadAccountingBundle(root,sha),approval={approvedSha:sha,approvedManifestDigest:args.get('approved-manifest-digest')??'',approvedPlanDigest:args.get('approved-plan-digest')??'',approvalRef:args.get('approval-ref')??'',backupRef:args.get('backup-reference')??'',restoreVerifiedRef:args.get('restore-verified-reference')??''};
 if(mode==='apply')validateBundleApproval(bundle,approval);
 else if(args.size!==2)throw Error('PLAN accepts only mode and exact candidate SHA');
 // Mirror existing production migration control. Never use generic cloud pool
 // or automatic registry sync. Target must be local deployment DB last132.
 dotenv.config({path:path.join(root,'.env')});dotenv.config({path:path.join(root,'.env.local'),override:true});
 const moduleWithLoad=Module as unknown as {_load:(request:string,parent:unknown,isMain:boolean)=>unknown},previous=moduleWithLoad._load;
 moduleWithLoad._load=function patched(request:string,parent:unknown,isMain:boolean){if(request==='server-only')return {};return previous.call(moduleWithLoad,request,parent,isMain);};
 const {getCurrentDbTarget,getLocalPool,closePool}=await import('../../src/lib/db');
 const {assertProductionMigrationLocalTarget}=await import('./migration-control');
 assertProductionMigrationLocalTarget(getCurrentDbTarget());
 try{
  const pool=await getLocalPool();
  if(mode==='plan'){
   const plan=await planAccountingBundle(pool,bundle,'production');console.log(JSON.stringify({mode,plan},null,2));
   if(plan.status==='blocked')process.exitCode=1;
   return;
  }
  const result=await applyAccountingBundle(pool,bundle,'production',approval);
  console.log(JSON.stringify({mode,...result,ok:true,flagsChanged:false,historicWritesApplied:false},null,2));
 }finally{await closePool();}
}
main().catch(error=>{console.error(error instanceof Error?error.message:'Accounting bundle failed');process.exitCode=1;});
