import {describe,it,expect} from 'vitest';
import {createHash} from 'node:crypto';
import {validateRecoveryReceipt} from '../../../scripts/drvo/accounting-recovery-receipt';
const now=Date.parse('2026-12-24T20:00:00Z');
const backupId='casher-accounting-'+ 'a'.repeat(32)+'.bak',backupSha256='b'.repeat(64);
const registry={registryManifestDigest:'1'.repeat(64),registeredRowsDigest:'2'.repeat(64)};
const base={...registry,pendingMigrationId:53,pendingMigrationKey:'casher-accounting-additive-v1',scope:'production-recovery',sourceDatabase:'last132',backupId,backupSha256,copyOnly:true,checksumVerified:true,restoreVerified:true,integrityVerified:true,infraSha:'c'.repeat(40),accountingSourceSha:'d'.repeat(40),planApprovalRef:'fixture-plan-approval',accountingManifestDigest:'e'.repeat(64),accountingPlanDigest:'f'.repeat(64),sourceEngineMajor:17,restoreEngineMajor:17,restoreDatabase:'casher_accounting_recovery',approvalRef:'owner-approved-fixture',verifiedAtUtc:'2026-12-24T19:00:00Z'};
const serialize=(v:Record<string,unknown>)=>Buffer.from(JSON.stringify(v));
const approval=(raw:Buffer)=>({approvedSha:base.accountingSourceSha,approvedManifestDigest:base.accountingManifestDigest,approvedPlanDigest:base.accountingPlanDigest,approvalRef:'github-pr-fixture',backupRef:backupId+':sha256:'+backupSha256,restoreVerifiedRef:'sha256:'+createHash('sha256').update(raw).digest('hex')});
describe('trusted recovery receipt',()=>{
 it('accepts exact fresh scoped recovery proof and rejects incorrect file digest',()=>{const raw=serialize(base);expect(validateRecoveryReceipt(raw,approval(raw),registry,now)).toMatchObject(base);expect(()=>validateRecoveryReceipt(raw,{...approval(raw),restoreVerifiedRef:'sha256:'+'0'.repeat(64)},registry,now)).toThrow()});
 it.each([{sourceDatabase:'other'},{restoreEngineMajor:16},{restoreDatabase:'last132'},{registeredRowsDigest:'0'.repeat(64)},{registryManifestDigest:'0'.repeat(64)},{pendingMigrationId:52},{copyOnly:false},{integrityVerified:false},{accountingSourceSha:'0'.repeat(40)},{accountingPlanDigest:'0'.repeat(64)},{verifiedAtUtc:'2026-12-21T00:00:00Z'}])('rejects fabricated or stale proof %s',patch=>{const raw=serialize({...base,...patch});expect(()=>validateRecoveryReceipt(raw,approval(raw),registry,now)).toThrow()});
});
