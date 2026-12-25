import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {BundleApproval} from './casher-accounting-bundle-core';
const ROOT='/var/lib/drvo-casher-recovery';
const SHA=/^[a-f0-9]{40}$/;
const fail=():never=>{throw Error('Trusted accounting recovery receipt unavailable or does not match exact approved candidate');};
export type RegistryRecoveryEvidence={registryManifestDigest:string;registeredRowsDigest:string};
export function validateRecoveryReceipt(raw:Buffer,approval:BundleApproval,registry:RegistryRecoveryEvidence,now=Date.now()){
 const ref=/^(casher-accounting-[a-f0-9]{32}\.bak):sha256:([a-f0-9]{64})$/.exec(approval.backupRef);
 const digest=/^sha256:([a-f0-9]{64})$/.exec(approval.restoreVerifiedRef);
 if(!ref||!digest||!raw.length||raw.length>16384||createHash('sha256').update(raw).digest('hex')!==digest[1])return fail();
 let v:Record<string,unknown>;
 try{v=JSON.parse(raw.toString('utf8'));}catch{return fail();}
 if(!v||v.scope!=='production-recovery'||v.sourceDatabase!=='last132'||v.backupId!==ref[1]||v.backupSha256!==ref[2]||
  v.copyOnly!==true||v.checksumVerified!==true||v.restoreVerified!==true||v.integrityVerified!==true||
  typeof v.infraSha!=='string'||!SHA.test(v.infraSha)||v.accountingSourceSha!==approval.approvedSha||
  v.accountingManifestDigest!==approval.approvedManifestDigest||v.accountingPlanDigest!==approval.approvedPlanDigest||
  v.registryManifestDigest!==registry.registryManifestDigest||v.registeredRowsDigest!==registry.registeredRowsDigest||v.pendingMigrationId!==53||v.pendingMigrationKey!=='casher-accounting-additive-v1'||
  v.sourceEngineMajor!==17||v.restoreEngineMajor!==17||v.restoreDatabase!=='casher_accounting_recovery'||
  typeof v.approvalRef!=='string'||!v.approvalRef||typeof v.planApprovalRef!=='string'||!v.planApprovalRef||typeof v.verifiedAtUtc!=='string')return fail();

 const verified=Date.parse(v.verifiedAtUtc);
 if(!Number.isFinite(verified)||verified>now||now-verified>24*60*60*1000)return fail();
 return v;
}
/** Protected native recovery receipt; no user-controlled path, no elevation, no writes. */
export function requireTrustedAccountingRecovery(approval:BundleApproval,registry:RegistryRecoveryEvidence){
 const match=/^(casher-accounting-[a-f0-9]{32})\.bak:sha256:[a-f0-9]{64}$/.exec(approval.backupRef);
 if(!match)return fail();
 const parent=fs.lstatSync(ROOT);
 if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==0||(parent.mode&0o777)!==0o700)return fail();
 const fd=fs.openSync(path.join(ROOT,match[1]+'.receipt.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const st=fs.fstatSync(fd);
  if(!st.isFile()||st.uid!==0||(st.mode&0o777)!==0o600||st.size<=0||st.size>16384)return fail();
  return validateRecoveryReceipt(fs.readFileSync(fd),approval,registry);
 }finally{fs.closeSync(fd);}
}
