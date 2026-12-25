import {describe,it,expect} from 'vitest';
import {productTargetReleaseConfig,productTargetFeatureScope,productTargetReaderScope} from '@/lib/sales/productTargetReleasePolicy';
const tenantId='413d433e-f36b-1410-8820-009ec495c7e1',scope={tenantId,branchId:1};
const flags=Object.fromEntries(['POS_SALE_IDEMPOTENCY_ENABLED','PRODUCT_TARGET_LEDGER_ENABLED','PRODUCT_TARGET_PAYOUT_ALLOCATION_ENABLED',
'PRODUCT_TARGET_CLAIM_ROLLOVER_ENABLED','PRODUCT_TARGET_DASHBOARD_READ_ENABLED','PRODUCT_TARGET_DASHBOARD_ALLOCATIONS_ENABLED',
'PRODUCT_TARGET_CLAIM_DASHBOARD_READ_ENABLED','PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED'].map(f=>[f,'true']));
const ready={...flags,EMP_LEDGER_DUAL_WRITE_ENABLED:'true',CASHER_PRODUCT_TARGET_LEDGER_READ:'1',PRODUCT_TARGET_RELEASE_MODE:'approved',PRODUCT_TARGET_RELEASE_SCOPES_JSON:JSON.stringify([scope])};
describe('product target release',()=>{
 it('default off and exact scope only',()=>{expect(productTargetReleaseConfig(scope,{}).state).toBe('off');expect(productTargetReleaseConfig(scope,ready).state).toBe('ready');expect(productTargetReleaseConfig({...scope,branchId:2},ready).state).toBe('off');});
 it('rejects malformed and duplicate scopes',()=>{expect(productTargetReleaseConfig(scope,{...ready,PRODUCT_TARGET_RELEASE_SCOPES_JSON:'*'}).state).toBe('off');expect(productTargetReleaseConfig(scope,{...ready,PRODUCT_TARGET_RELEASE_SCOPES_JSON:JSON.stringify([scope,scope])}).state).toBe('off');});
 it('blocks incomplete or paused deployment',()=>{expect(productTargetReleaseConfig(scope,{...ready,PRODUCT_TARGET_PARTNER_EXCLUSION_ENABLED:'false'}).state).toBe('blocked');expect(productTargetReleaseConfig(scope,{...ready,PRODUCT_TARGET_RELEASE_MODE:'paused'}).state).toBe('blocked');});
 it('requires disposable fixture configuration',()=>{const d={...ready,PRODUCT_TARGET_RELEASE_MODE:'disposable',CI:'true',CUT_CLUB_CLAIM_EPHEMERAL_SQL:'1',CUT_CLUB_CLAIM_EPHEMERAL_HOST:'127.0.0.1'};expect(productTargetReleaseConfig(scope,d).state).toBe('ready');expect(productTargetReleaseConfig(scope,{...d,CUT_CLUB_CLAIM_EPHEMERAL_HOST:'remote'}).state).toBe('blocked');});
});

it('global switches alone never expose product capabilities and paused retains only exact scope',()=>{
 expect(productTargetFeatureScope(scope,{...ready,PRODUCT_TARGET_RELEASE_MODE:'off'})).toBe(false);
 expect(productTargetFeatureScope(scope,{...ready,PRODUCT_TARGET_RELEASE_MODE:'paused'})).toBe(true);
 expect(productTargetFeatureScope({...scope,branchId:3},ready)).toBe(false);
 expect(productTargetFeatureScope({...scope,tenantId:'da1bbe10-94ab-42b3-88bf-76dd0905b201'},ready)).toBe(false);
 expect(productTargetFeatureScope(scope,{...ready,PRODUCT_TARGET_RELEASE_MODE:'disposable'})).toBe(false);
 expect(productTargetFeatureScope({...scope,branchId:3},{...ready,PRODUCT_TARGET_RELEASE_SCOPES_JSON:JSON.stringify([scope,{...scope,branchId:3}])})).toBe(true);
});

it('off with retained exact allowlist preserves read-only history, but not unrelated scopes or writes',()=>{
 const off={...ready,PRODUCT_TARGET_RELEASE_MODE:'off'};
 expect(productTargetReaderScope(scope,off)).toBe(true);
 expect(productTargetFeatureScope(scope,off)).toBe(false);
 expect(productTargetReaderScope({...scope,branchId:2},off)).toBe(false);
 expect(productTargetReaderScope(scope,{...off,PRODUCT_TARGET_RELEASE_SCOPES_JSON:'[]'})).toBe(false);
 expect(productTargetReaderScope(scope,{...off,PRODUCT_TARGET_RELEASE_MODE:'disposable'})).toBe(false);
});
