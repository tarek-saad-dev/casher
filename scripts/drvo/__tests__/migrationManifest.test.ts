import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import {
  assertDrvoMigrationManifestValid,
  DRVO_MIGRATIONS,
  getDrvoModuleRequiredMigrations,
} from '../migrations/index';
import { checksumFile } from '../checksum';
import { readSqlBatches } from '../sqlBatch';
import {
  assertAllDrvoRolloutContracts,
  drvoModuleRequiredMigrationsFromManifest,
} from '../../../src/platform/drvo/moduleManifest';
import { assertDrvoDeployManifestConsistent } from '../readiness';

describe('DRVO migration manifest', () => {
  it('has valid ordering, unique ids/keys, and resolvable dependencies', () => {
    expect(() => assertDrvoMigrationManifestValid()).not.toThrow();
    expect(DRVO_MIGRATIONS.map((m) => m.migrationId)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70,
    ]);
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('tenant-brand-profile');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('employee-late-deduction');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain(
      'commercial-subscription-tenant-apps',
    );
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('messaging-tenancy');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('public-self-service-signup');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('tenant-plan-requests');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('modular-commercial-drafts');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('modular-draft-selection-catalog');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('modular-quote-requests');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('modular-inquiry-reviews');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('tariff-research-review');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('employee-late-deduction');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('booking-cashier-handoff');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('retail-product-catalog');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('customer-education-occupation-profile');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('cut-club-member-wallet-auth');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('booking-hold-key');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).toContain('ins-cash-move-sales-guard');
    expect(DRVO_MIGRATIONS.map((m) => m.migrationKey)).not.toContain('pos-prerequisites');
  });

  it('enforces extracted rollout contracts and aligns module migration keys', () => {
    expect(() => assertAllDrvoRolloutContracts()).not.toThrow();
    expect(() => assertDrvoDeployManifestConsistent()).not.toThrow();
    expect(drvoModuleRequiredMigrationsFromManifest()).toEqual(getDrvoModuleRequiredMigrations());
  });

  it('uses stable checksums for SQL-backed migrations', () => {
    const duration=DRVO_MIGRATIONS.find(m=>m.migrationKey==='queue-ticket-duration')!;
    expect(duration.migrationId).toBe(69);expect(duration.dependencies).toEqual(['booking-prerequisites']);
    expect(duration.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short'});
    expect(duration.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/069-queue-ticket-duration/schema.sql')));
    const evidence=DRVO_MIGRATIONS.find(m=>m.migrationKey==='unified-employee-expense-evidence')!;
    expect(evidence.migrationId).toBe(70);expect(evidence.control.requiresBackup).toBe(false);expect(evidence.reconcileBaseline).toBeUndefined();
    expect(evidence.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/070-unified-employee-expense-evidence/schema.sql')));
    expect(duration.checksum).toBe('3b905058e0d01f2fe0565e5b3295ecbbf717d393c958e53e555fd2738bc453c4');
    const platform = DRVO_MIGRATIONS.find((m) => m.migrationKey === 'platform-core')!;
    const treasury = DRVO_MIGRATIONS.find((m) => m.migrationKey === 'treasury-movement-registry')!;
    const holdKey = DRVO_MIGRATIONS.find((m) => m.migrationKey === 'booking-hold-key')!;
    expect(platform.checksum).toBe(
      checksumFile(
        path.join(process.cwd(), 'db/drvo-migrations/001-platform-core/schema.sql'),
      ),
    );
    expect(treasury.checksum).toBe(
      checksumFile(
        path.join(process.cwd(), 'db/drvo-migrations/006-treasury-movement-registry/schema.sql'),
      ),
    );
    expect(holdKey.checksum).toBe(
      checksumFile(
        path.join(process.cwd(), 'db/drvo-migrations/007-booking-hold-key/schema.sql'),
      ),
    );
    const referral=DRVO_MIGRATIONS.find(m=>m.migrationKey==='referral-discounts')!;
    expect(referral.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/023-referral-discounts/schema.sql')));
    expect(referral.control).toMatchObject({kind:'schema',risk:'MEDIUM',requiresBackup:true});
    const idempotency=DRVO_MIGRATIONS.find(m=>m.migrationKey==='pos-sale-idempotency')!;
    expect(idempotency.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/024-pos-sale-idempotency/schema.sql')));
    const invoiceHistory=DRVO_MIGRATIONS.find(m=>m.migrationKey==='pos-sale-invoice-history')!;
    expect(invoiceHistory.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/041-pos-sale-invoice-history/schema.sql')));
    expect(invoiceHistory.dependencies).toContain('pos-sale-idempotency');
    expect(invoiceHistory.migrationId).toBe(41);
    const partner=DRVO_MIGRATIONS.find(m=>m.migrationKey==='partners-financial-overrides')!;
    expect(partner.migrationId).toBe(40);
    expect(partner.checksum).toBe('446f96db120b3afb66cc764435ec99686b05ca97e6328fb11213b3a143d13ce7');
    expect(partner.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/040-partners-overrides/schema.sql')));
    expect(partner.dependencies).toContain('master-data-tenancy');
    expect(partner.control.requiresBackup).toBe(true);
    const moderation=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-club-member-moderation')!;
    expect(moderation.migrationId).toBe(42);
    expect(moderation.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/042-cut-club-member-moderation/schema.sql')));
    expect(moderation.dependencies).toContain('cut-club-member-wallet-auth');
    expect(moderation.control.requiresBackup).toBe(true);
    expect(invoiceHistory.checksum).toBe('497c1488df7f0f0532f2e2deedd935bfe116033a5ecefca8b83a08e2618dc90f');
    const drafts=DRVO_MIGRATIONS.find(m=>m.migrationKey==='referral-program-drafts')!;
    expect(drafts.migrationId).toBe(43);
    expect(drafts.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/043-referral-program-drafts/schema.sql')));
    expect(drafts.checksum).toBe('1f7b9b82c437314b504c46460a7527219e204e52d46926f7a20e565e843c33da');
    expect(drafts.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true});
    const lifecycle=DRVO_MIGRATIONS.find(m=>m.migrationKey==='referral-program-lifecycle')!;
    expect(lifecycle.migrationId).toBe(44);
    expect(lifecycle.dependencies).toEqual(['referral-program-drafts']);
    expect(lifecycle.checksum).toBe('43551bda207a14805a1a4a6f9882fc5ec27eb3dd256030629060b884b9392486');
    expect(lifecycle.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true});
    expect(lifecycle.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/044-referral-program-lifecycle/schema.sql')));
    const allocation=DRVO_MIGRATIONS.find(m=>m.migrationKey==='referral-program-allocation')!;
    expect(allocation.migrationId).toBe(45);
    expect(allocation.dependencies).toContain('referral-program-lifecycle');
    expect(allocation.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/045-referral-program-allocation/schema.sql')));
    const vouchers=DRVO_MIGRATIONS.find(m=>m.migrationKey==='referral-program-vouchers')!;
    expect(vouchers.migrationId).toBe(46);
    expect(vouchers.dependencies).toContain('referral-program-allocation');
    expect(vouchers.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/046-referral-program-vouchers/schema.sql')));
    const credit=DRVO_MIGRATIONS.find(m=>m.migrationKey==='referral-program-credit')!;
    expect(credit.migrationId).toBe(47);
    expect(credit.dependencies).toContain('referral-program-vouchers');
    expect(credit.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/047-referral-program-credit/schema.sql')));
    const restoration=DRVO_MIGRATIONS.find(m=>m.migrationKey==='referral-credit-restoration')!;
    expect(restoration.migrationId).toBe(48);
    expect(restoration.dependencies).toContain('referral-program-credit');
    expect(restoration.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/048-referral-credit-restoration/schema.sql')));
    const rewardCommand=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-club-reward-command')!;
    expect(rewardCommand.migrationId).toBe(49);
    expect(rewardCommand.dependencies).toEqual(['cut-club-member-wallet-auth']);
    expect(rewardCommand.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(rewardCommand.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/049-cut-club-reward-command/schema.sql')));
    const pricingV2=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-club-reward-pricing-v2')!;
    expect(pricingV2.migrationId).toBe(50);
    expect(pricingV2.dependencies).toEqual(['cut-club-reward-command']);
    expect(pricingV2.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(pricingV2.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/050-cut-club-reward-pricing-v2/schema.sql')));
    const mysteryBox=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-club-mystery-box')!;
    expect(mysteryBox.migrationId).toBe(51);
    expect(mysteryBox.dependencies).toEqual(['cut-club-reward-pricing-v2']);
    expect(mysteryBox.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(mysteryBox.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/051-cut-club-mystery-box/schema.sql')));
    const referralTree=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-club-referral-tree')!;
    expect(referralTree.migrationId).toBe(52);
    expect(referralTree.dependencies).toEqual(['referral-discounts']);
    expect(referralTree.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(referralTree.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/052-cut-club-referral-tree/schema.sql')));
    const bookingOffers=DRVO_MIGRATIONS.find(m=>m.migrationKey==='booking-offers')!;
    expect(bookingOffers.migrationId).toBe(54);
    expect(bookingOffers.dependencies).toEqual(['booking-prerequisites']);
    expect(bookingOffers.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(bookingOffers.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/054-booking-offers/schema.sql')));
    const employeeExpensePolicy=DRVO_MIGRATIONS.find(m=>m.migrationKey==='employee-expense-policy')!;
    expect(employeeExpensePolicy.migrationId).toBe(55);
    expect(employeeExpensePolicy.dependencies).toContain('master-data-tenancy');
    expect(employeeExpensePolicy.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/055-employee-expense-policy/schema.sql')));
    const branchDayHours=DRVO_MIGRATIONS.find(m=>m.migrationKey==='branch-day-hours')!;
    expect(branchDayHours.migrationId).toBe(56);
    expect(branchDayHours.dependencies).toEqual(['booking-prerequisites']);
    expect(branchDayHours.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short'});
    expect(branchDayHours.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/056-branch-day-hours/schema.sql')));
    const changeLog=DRVO_MIGRATIONS.find(m=>m.migrationKey==='appointment-change-log')!;
    expect(changeLog.migrationId).toBe(57);
    expect(changeLog.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short'});
    expect(changeLog.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/057-appointment-change-log/schema.sql')));
    const offerEvents=DRVO_MIGRATIONS.find(m=>m.migrationKey==='booking-offer-events')!;
    expect(offerEvents.migrationId).toBe(58);
    expect(offerEvents.dependencies).toEqual(['booking-offers']);
    expect(offerEvents.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(offerEvents.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/058-booking-offer-events/schema.sql')));
    const cutPass=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-pass')!;
    expect(cutPass.migrationId).toBe(59);
    expect(cutPass.dependencies).toEqual(['booking-prerequisites']);
    expect(cutPass.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(cutPass.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/059-cut-pass/schema.sql')));
    const schools=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-club-schools')!;
    expect(schools.migrationId).toBe(60);
    expect(schools.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short'});
    expect(schools.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/060-cut-club-schools/schema.sql')));
    const cutStore=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-store-commerce')!;
    expect(cutStore.migrationId).toBe(61);
    expect(cutStore.dependencies).toEqual(['master-data-tenancy']);
    expect(cutStore.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(cutStore.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/061-cut-store-commerce/schema.sql')));
    const bilingual=DRVO_MIGRATIONS.find(m=>m.migrationKey==='category-bilingual-names')!;
    expect(bilingual.migrationId).toBe(62);
    expect(bilingual.dependencies).toContain('master-data-tenancy');
    expect(bilingual.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/062-category-bilingual-names/schema.sql')));
    const recommendation=DRVO_MIGRATIONS.find(m=>m.migrationKey==='booking-recommendation-rank')!;
    expect(recommendation.migrationId).toBe(63);
    expect(recommendation.dependencies).toContain('category-bilingual-names');
    expect(recommendation.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/063-booking-recommendation-rank/schema.sql')));
    const publicNames=DRVO_MIGRATIONS.find(m=>m.migrationKey==='booking-barber-display-names')!;
    expect(publicNames.migrationId).toBe(64);
    expect(publicNames.dependencies).toContain('master-data-tenancy');
    expect(publicNames.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/064-booking-barber-display-names/schema.sql')));
    const salonLink=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-store-salon-link')!;
    expect(salonLink.migrationId).toBe(65);
    expect(salonLink.dependencies).toEqual(['cut-store-commerce']);
    expect(salonLink.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(salonLink.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/065-cut-store-salon-link/schema.sql')));
    const passRequests=DRVO_MIGRATIONS.find(m=>m.migrationKey==='cut-pass-requests')!;
    expect(passRequests.migrationId).toBe(66);
    expect(passRequests.dependencies).toEqual(['cut-pass']);
    expect(passRequests.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:true,lockProfile:'short'});
    expect(passRequests.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/066-cut-pass-requests/schema.sql')));
    const historicalCorrection=DRVO_MIGRATIONS.find(m=>m.migrationKey==='historical-deduction-47302-event')!;
    expect(historicalCorrection.migrationId).toBe(67);
    expect(historicalCorrection.dependencies).toEqual(['casher-accounting-additive-v1']);
    expect(historicalCorrection.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short'});
    expect(historicalCorrection.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/067-historical-deduction-47302-event/schema.sql')));
    const managementFee=DRVO_MIGRATIONS.find(m=>m.migrationKey==='partner-management-fee')!;
    expect(managementFee.migrationId).toBe(68);
    expect(managementFee.dependencies).toEqual(['master-data-tenancy']);
    expect(managementFee.control).toMatchObject({kind:'schema',risk:'LOW',requiresBackup:false,lockProfile:'short'});
    expect(managementFee.checksum).toBe(checksumFile(path.join(process.cwd(),'db/drvo-migrations/068-partner-management-fee/schema.sql')));
    const memberWallet=DRVO_MIGRATIONS.find((m)=>m.migrationKey==='cut-club-member-wallet-auth')!;
    expect(memberWallet.checksum).toBe(
      checksumFile(path.join(process.cwd(),'db/drvo-migrations/026-cut-club-member-wallet/schema.sql')),
    );
    expect(memberWallet.control).toMatchObject({
      kind:'schema',risk:'MEDIUM',requiresBackup:true,lockProfile:'short',
    });
  });

  it('registry SQL defines DrvoSchemaMigration', () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), 'db/drvo-migrations/000-registry/schema.sql'),
      'utf8',
    );
    expect(sql).toContain('DrvoSchemaMigration');
    expect(sql).toContain('MigrationKey');
    expect(sql).toContain('Checksum');
  });

  it('module required migrations reference manifest keys', () => {
    const keys = new Set(DRVO_MIGRATIONS.map((m) => m.migrationKey));
    for (const [mod, required] of Object.entries(getDrvoModuleRequiredMigrations())) {
      for (const key of required) {
        expect(keys.has(key), `${mod} requires unknown ${key}`).toBe(true);
      }
    }
  });

  it('platform-core and treasury SQL parse into batches', () => {
    const platformBatches = readSqlBatches(
      path.join(process.cwd(), 'db/drvo-migrations/001-platform-core/schema.sql'),
    );
    expect(platformBatches.length).toBeGreaterThan(0);
    expect(platformBatches.join('\n')).toContain('dbo.Tenant');
  });

  it('SalonPackConfig ensure is insert-only (no overwrite)', () => {
    const bootstrap = fs.readFileSync(
      path.join(process.cwd(), 'scripts/drvo/platformBootstrap.ts'),
      'utf8',
    );
    const registrySeed = fs.readFileSync(
      path.join(process.cwd(), 'src/platform/registry/seedTenantRegistry.ts'),
      'utf8',
    );
    expect(bootstrap).toContain('seedTenantRegistry');
    expect(registrySeed).toContain(
      'IF NOT EXISTS (SELECT 1 FROM dbo.SalonPackConfig WHERE TenantId = @tenantId)',
    );
    expect(registrySeed).not.toMatch(/UPDATE dbo\.SalonPackConfig\s+SET ManifestJson/);
  });
});
