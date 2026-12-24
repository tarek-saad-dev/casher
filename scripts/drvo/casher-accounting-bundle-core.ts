/** Isolated manual additive bundle. Never import into the automatic DRVO manifest. */
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import sql,{type ConnectionPool,type Transaction} from 'mssql';

export const BUNDLE_KEY='casher-accounting-additive-v1';
export const ACCOUNTING_DDL_PATHS=[
 'db/migrations/proposed-invoice-correction-event.sql',
 'db/migrations/proposed-invoice-correction-replacement.sql',
 'docs/product-target-draft/apply-product-target-earning.sql',
 'db/migrations/proposed-product-target-ledger.sql',
 'db/migrations/proposed-product-target-correction-link.sql',
 'db/migrations/proposed-product-target-claim-rollover.sql',
] as const;
export const ACCOUNTING_CHECK_PATHS=[
 'db/migrations/check-invoice-correction-readiness.sql',
 'db/migrations/check-product-target-readiness.sql',
] as const;
const HEX=/^[a-f0-9]{64}$/i,SHA=/^[a-f0-9]{40}$/i;
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const die=(message:string):never=>{throw Error(message);};
type FileEntry={path:string;kind:'ddl'|'verify';sha256:string;sql:string};
export type AccountingBundle={key:string;sourceSha:string;files:FileEntry[];manifestDigest:string};
export type BundleTarget='production'|'disposable';
type SqlScope=ConnectionPool|Transaction;
type Receipt={BundleKey:string;ReceiptID:string;DatabaseName:string;SourceSha:string;ManifestDigest:string;PlanDigest:string;ApprovalRef:string;BackupRef:string;RestoreVerifiedRef:string;AppliedAtUtc:Date};
export type BundleApproval={approvedSha:string;approvedManifestDigest:string;approvedPlanDigest:string;approvalRef:string;backupRef:string;restoreVerifiedRef:string};
type Plan={status:'ready-to-apply'|'already-applied'|'blocked';database:string;sourceSha:string;manifestDigest:string;planDigest:string;files:{path:string;kind:string;sha256:string}[];reason?:string;receipt?:Receipt};

function fixedEntries(){return [...ACCOUNTING_DDL_PATHS.map(path=>({path,kind:'ddl' as const})),...ACCOUNTING_CHECK_PATHS.map(path=>({path,kind:'verify' as const}))];}
function digest(sha:string,files:FileEntry[]){
 return hash(JSON.stringify({key:BUNDLE_KEY,sourceSha:sha.toLowerCase(),files:files.map(({path,kind,sha256})=>({path,kind,sha256}))}));
}
/** Fixed path list; test-only reader injection exercises corruption and rollback. */
export function buildAccountingBundle(sourceSha:string,read:(relative:string)=>Buffer):AccountingBundle{
 if(!SHA.test(sourceSha))return die('Full immutable source SHA required');
 const files=fixedEntries().map(e=>{const bytes=read(e.path);const body=bytes.toString('utf8');if(!body.trim()||!Buffer.from(body,'utf8').equals(bytes))return die('Bundle script is not valid UTF-8: '+e.path);return{...e,sha256:hash(bytes),sql:body};});
 const normalized=sourceSha.toLowerCase();return{key:BUNDLE_KEY,sourceSha:normalized,files,manifestDigest:digest(normalized,files)};
}
export function loadAccountingBundle(root:string,sourceSha:string){return buildAccountingBundle(sourceSha,p=>readFileSync(path.join(root,p)));}
export function verifyAccountingBundle(bundle:AccountingBundle){
 if(bundle.key!==BUNDLE_KEY||!SHA.test(bundle.sourceSha)||bundle.files.length!==fixedEntries().length)return die('Invalid accounting bundle identity');
 for(const [i,e] of fixedEntries().entries()){
  const actual=bundle.files[i];
  if(actual.path!==e.path||actual.kind!==e.kind||actual.sha256!==hash(actual.sql))return die('Accounting bundle file identity/hash mismatch: '+e.path);
 }
 if(bundle.manifestDigest!==digest(bundle.sourceSha,bundle.files))return die('Accounting bundle manifest digest mismatch');
}
/** SQL Server GO is a batch boundary, not a transaction boundary. No SQLCMD
 * commands or repeat batches allowed. Each exact reviewed file stays in the
 * same caller transaction/session. */
export function splitAccountingSqlBatches(code:string):string[]{
 if(code.split(/\r?\n/).some(line=>/^\s*(?::[a-z]|!!|GO\s+\d+)/i.test(line)))return die('SQLCMD metacommands/repeated GO are not supported');
 return code.split(/^\s*GO\s*(?:--[^\r\n]*)?$/gmi).map(s=>s.trim()).filter(Boolean);
}
function request(scope:SqlScope){return scope instanceof sql.Transaction?new sql.Request(scope):new sql.Request(scope);}
const disposableDb='CasherAccountingBundleSmoke',productionDb='last132';
async function assertTarget(scope:SqlScope,target:BundleTarget){
 const expected=target==='production'?productionDb:disposableDb;
 if(target==='disposable'&&process.env.CASHER_ACCOUNTING_BUNDLE_FIXTURE!=='1')return die('Disposable accounting bundle marker mode required');
 const r=await request(scope).input('expected',sql.NVarChar(128),expected).input('fixture',sql.Bit,target==='disposable').query(`
 IF DB_NAME()<>@expected THROW 51600,'Unexpected database target for accounting bundle',1;
 IF @fixture=1 BEGIN
  IF OBJECT_ID(N'dbo.CasherAccountingBundleFixtureMarker',N'U') IS NULL THROW 51601,'Disposable fixture marker missing',1;
  EXEC(N'IF NOT EXISTS(SELECT 1 FROM dbo.CasherAccountingBundleFixtureMarker WHERE ID=818) THROW 51601,''Disposable fixture marker missing'',1;');
 END;
 SELECT DB_NAME() AS db;`);
 if(r.recordset[0]?.db!==expected)return die('Unexpected SQL target');
 return expected;
}
const tableNames=['TblInvoiceCorrectionEvent','TblInvoiceCorrectionReplacement','ProductTargetEarning','ProductTargetLedgerPosting','ProductTargetEarningReversalProof','ProductTargetPayoutAllocation','ProductTargetCorrectionLink','ProductTargetClaimRollover'];
const sequenceNames=['ProductTargetLedgerPostingSeq','ProductTargetClaimRolloverSeq'];
const triggerNames=['TR_TblInvoiceCorrectionEvent_Immutable','TR_InvoiceCorrectionReplacement_Immutable','ProductTargetEarning_Immutable','TR_ProductTargetLedgerPosting_Immutable','TR_ProductTargetReversalProof_Immutable','TR_ProductTargetAllocation_Immutable','TR_ProductTargetCorrectionLink_Immutable','TR_ProductClaim_Immutable','TR_ProductClaim_LedgerImmutable'];
const requiredLedgerColumns=['ID','EmpID','BranchID','EntryDate','EntryDirection','EntryReason','Amount','PayrollMonth','RefType','RefID','CashMoveID','AttendanceID','Notes','IsVoided','CreatedByUserID','CreatedAt'];
async function readSchemaState(scope:SqlScope){
 const quote=(names:string[])=>names.map(n=>"N'"+n+"'").join(',');
 const r=await request(scope).query(`
 SELECT o.name,o.type FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id WHERE s.name=N'dbo' AND ((o.type=N'U' AND o.name IN(${quote(tableNames)})) OR (o.type=N'SO' AND o.name IN(${quote(sequenceNames)})) OR (o.type=N'TR' AND o.name IN(${quote(triggerNames)}))) ORDER BY o.type,o.name;
 SELECT c.name,c.system_type_id,c.max_length,c.precision,c.scale,c.is_nullable FROM sys.columns c WHERE c.object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U') ORDER BY c.name;
 SELECT name,definition,is_disabled,is_not_trusted FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U') AND name IN(N'CK_TblEmpLedgerEntry_EntryReason',N'CK_ProductTargetLedgerReasonBinding') ORDER BY name;
 SELECT i.name,i.is_unique,i.is_disabled,i.has_filter,i.filter_definition,k.key_ordinal,c.name AS column_name FROM sys.indexes i JOIN sys.index_columns k ON k.object_id=i.object_id AND k.index_id=i.index_id JOIN sys.columns c ON c.object_id=k.object_id AND c.column_id=k.column_id
 WHERE i.object_id=OBJECT_ID(N'dbo.TblEmpLedgerEntry',N'U') AND i.name IN(N'UX_TblEmpLedgerEntry_ActiveRefReason',N'UX_TblEmpLedgerEntry_ActiveRefReason_Branch') ORDER BY i.name,k.key_ordinal,c.name;
 SELECT CASE WHEN OBJECT_ID(N'dbo.CasherAccountingBundleReceipt',N'U') IS NULL THEN 0 ELSE 1 END AS receiptPresent;
 `);
 const sets=r.recordsets as unknown as [Record<string,unknown>[],Record<string,unknown>[],Record<string,unknown>[],Record<string,unknown>[],{receiptPresent:number}[]];
 return {objects:sets[0],ledgerColumns:sets[1],ledgerChecks:sets[2],ledgerIndexes:sets[3],receiptPresent:sets[4]?.[0]?.receiptPresent===1};
}
function assertBaseline(state:Awaited<ReturnType<typeof readSchemaState>>){
 const cols=new Set(state.ledgerColumns.map(c=>c.name));
 if(requiredLedgerColumns.some(c=>!cols.has(c)))return die('Employee ledger baseline columns missing');
 const reason=state.ledgerChecks.find(r=>r.name==='CK_TblEmpLedgerEntry_EntryReason');
 if(!reason||Number(reason.is_disabled)!==0||Number(reason.is_not_trusted)!==0||typeof reason.definition!=='string'||!reason.definition||/product_target/i.test(reason.definition)||state.ledgerChecks.some(r=>r.name==='CK_ProductTargetLedgerReasonBinding'))return die('Existing employee ledger reason constraint requires reviewed reconciliation');
 const unique=state.ledgerIndexes.filter(r=>{const filter=String(r.filter_definition??'').toLowerCase().replace(/[\[\]()\s]/g,'');return Number(r.is_unique)===1&&Number(r.is_disabled)===0&&Number(r.has_filter)===1&&Number(r.key_ordinal)>0&&filter.includes('isvoided=0')&&filter.includes('reftypeisnotnull')&&filter.includes('refidisnotnull');});
 const groups=new Map<string,Set<unknown>>();
 for(const row of unique){let names=groups.get(String(row.name));if(!names){names=new Set();groups.set(String(row.name),names);}names.add(row.column_name);}
 if(![...groups.values()].some(set=>['RefType','RefID','EntryReason'].every(n=>set.has(n))))return die('Employee ledger active-ref uniqueness baseline unavailable');
}
async function readReceipt(scope:SqlScope):Promise<Receipt>{
 const r=await request(scope).input('key',sql.NVarChar(100),BUNDLE_KEY).query(`
 IF NOT EXISTS(SELECT 1 FROM sys.triggers WHERE parent_id=OBJECT_ID(N'dbo.CasherAccountingBundleReceipt',N'U') AND name=N'TR_CasherAccountingBundleReceipt_Immutable' AND is_disabled=0) THROW 51602,'Accounting bundle receipt immutability unavailable',1;
 SELECT TOP(2) * FROM dbo.CasherAccountingBundleReceipt WHERE BundleKey=@key;
 `);
 if(r.recordset.length!==1)return die('Accounting bundle receipt missing or ambiguous');
 return r.recordset[0] as Receipt;
}
async function checkReady(scope:SqlScope,bundle:AccountingBundle){
 for(const entry of bundle.files.filter(f=>f.kind==='verify'))for(const batch of splitAccountingSqlBatches(entry.sql))await request(scope).batch(batch);
}
export async function planAccountingBundle(scope:SqlScope,bundle:AccountingBundle,target:BundleTarget):Promise<Plan>{
 verifyAccountingBundle(bundle);
 const database=await assertTarget(scope,target),state=await readSchemaState(scope);
 let status:Plan['status']='ready-to-apply',reason:string|undefined,receipt:Receipt|undefined;
 const empty=state.objects.length===0&&!state.receiptPresent&&!state.ledgerChecks.some(c=>c.name==='CK_ProductTargetLedgerReasonBinding');
 if(empty)assertBaseline(state);
 else if(state.objects.length===tableNames.length+sequenceNames.length+triggerNames.length&&state.receiptPresent){
  try{await checkReady(scope,bundle);receipt=await readReceipt(scope);status='already-applied';}catch{status='blocked';reason='Prior accounting schema/receipt failed reviewed readiness; no automatic reconciliation';}
 }else{status='blocked';reason='Partial or pre-existing accounting schema; manual review required before any apply';}
 const files=bundle.files.map(({path,kind,sha256})=>({path,kind,sha256}));
 const planDigest=hash(JSON.stringify({key:BUNDLE_KEY,database,sourceSha:bundle.sourceSha,manifestDigest:bundle.manifestDigest,state,status}));
 return {status,database,sourceSha:bundle.sourceSha,manifestDigest:bundle.manifestDigest,planDigest,files,...(reason?{reason}:{}),...(receipt?{receipt}:{})};
}
export function validateBundleApproval(bundle:AccountingBundle,approval:BundleApproval){
 verifyAccountingBundle(bundle);
 if(!SHA.test(approval.approvedSha)||approval.approvedSha.toLowerCase()!==bundle.sourceSha||!HEX.test(approval.approvedManifestDigest)||approval.approvedManifestDigest.toLowerCase()!==bundle.manifestDigest||!HEX.test(approval.approvedPlanDigest))return die('Approved SHA/manifest/plan digest do not match');
 for(const [name,ref] of [['approval',approval.approvalRef],['backup',approval.backupRef],['verified restore',approval.restoreVerifiedRef]])if(typeof ref!=='string'||ref.trim()!==ref||ref.length<3||ref.length>300||/[\x00-\x1f]/.test(ref))return die('Explicit '+name+' reference required');
}
async function ensureOuter(tx:Transaction){
 const r=await request(tx).query('SELECT @@TRANCOUNT AS n,XACT_STATE() AS state;');
 if(r.recordset[0]?.n!==1||r.recordset[0]?.state!==1)return die('Accounting bundle transaction boundary was not preserved');
}
function receiptMatches(receipt:Receipt,bundle:AccountingBundle,approval:BundleApproval,database:string){
 return receipt.BundleKey===BUNDLE_KEY&&receipt.DatabaseName===database&&receipt.SourceSha===bundle.sourceSha&&receipt.ManifestDigest===bundle.manifestDigest&&receipt.PlanDigest===approval.approvedPlanDigest.toLowerCase()&&receipt.ApprovalRef===approval.approvalRef&&receipt.BackupRef===approval.backupRef&&receipt.RestoreVerifiedRef===approval.restoreVerifiedRef;
}
/** Caller provides an explicitly approved exact plan. No checkout flags or
 * business data are touched by this operation; DDL and receipt are atomic. */
export async function applyAccountingBundle(pool:ConnectionPool,bundle:AccountingBundle,target:BundleTarget,approval:BundleApproval){
 validateBundleApproval(bundle,approval);
 const database=await assertTarget(pool,target);
 const tx=new sql.Transaction(pool);await tx.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
 try{
  await request(tx).batch(`SET XACT_ABORT ON; DECLARE @result int; EXEC @result=sys.sp_getapplock @Resource=N'CasherAccountingAdditiveBundleV1',@LockMode=N'Exclusive',@LockOwner=N'Transaction',@LockTimeout=10000; IF @result<0 THROW 51603,'Accounting bundle lock unavailable',1;`);
  const plan=await planAccountingBundle(tx,bundle,target);
  if(plan.status==='already-applied'){
   if(!plan.receipt||!receiptMatches(plan.receipt,bundle,approval,database))return die('Previously applied accounting bundle requires separate reviewed reconciliation');
   await ensureOuter(tx);await tx.commit();return{receipt:plan.receipt,replayed:true};
  }
  if(plan.status!=='ready-to-apply'||plan.planDigest!==approval.approvedPlanDigest.toLowerCase())return die('Approved accounting PLAN changed or is blocked');
  for(const entry of bundle.files.filter(f=>f.kind==='ddl')){
   for(const batch of splitAccountingSqlBatches(entry.sql))await request(tx).batch(batch);
   await ensureOuter(tx);
  }
  await checkReady(tx,bundle);await ensureOuter(tx);
  const state=await readSchemaState(tx);
  if(state.objects.length!==tableNames.length+sequenceNames.length+triggerNames.length||state.receiptPresent)return die('Accounting post-check object set mismatch');
  await request(tx).batch(`
   CREATE TABLE dbo.CasherAccountingBundleReceipt(BundleKey nvarchar(100) NOT NULL PRIMARY KEY,ReceiptID uniqueidentifier NOT NULL UNIQUE,DatabaseName nvarchar(128) NOT NULL,SourceSha char(40) NOT NULL,ManifestDigest char(64) NOT NULL,PlanDigest char(64) NOT NULL,ApprovalRef nvarchar(300) NOT NULL,BackupRef nvarchar(300) NOT NULL,RestoreVerifiedRef nvarchar(300) NOT NULL,AppliedAtUtc datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
  `);
  await request(tx).batch(`CREATE TRIGGER dbo.TR_CasherAccountingBundleReceipt_Immutable ON dbo.CasherAccountingBundleReceipt AFTER UPDATE,DELETE AS BEGIN SET NOCOUNT ON; THROW 51604,'Accounting bundle receipt is immutable',1;END`);
  await request(tx).input('key',sql.NVarChar(100),BUNDLE_KEY).input('id',sql.UniqueIdentifier,randomUUID()).input('database',sql.NVarChar(128),database)
   .input('sha',sql.Char(40),bundle.sourceSha).input('manifest',sql.Char(64),bundle.manifestDigest).input('plan',sql.Char(64),plan.planDigest)
   .input('approval',sql.NVarChar(300),approval.approvalRef).input('backup',sql.NVarChar(300),approval.backupRef).input('restore',sql.NVarChar(300),approval.restoreVerifiedRef).query(`
   INSERT dbo.CasherAccountingBundleReceipt(BundleKey,ReceiptID,DatabaseName,SourceSha,ManifestDigest,PlanDigest,ApprovalRef,BackupRef,RestoreVerifiedRef)
   VALUES(@key,@id,@database,@sha,@manifest,@plan,@approval,@backup,@restore);`);
  const receipt=await readReceipt(tx);
  if(!receiptMatches(receipt,bundle,approval,database))return die('Accounting receipt mismatch');
  await ensureOuter(tx);await tx.commit();return{receipt,replayed:false};
 }catch(error){try{await tx.rollback();}catch{/* XACT_ABORT may have already reverted */}throw error;}
}
