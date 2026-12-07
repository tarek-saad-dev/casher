import type { DrvoMigrationDefinition } from '../types';
import { platformCoreMigration } from './001-platform-core';
import { platformBootstrapMigration } from './002-platform-bootstrap';
import { bookingPrerequisitesMigration } from './003-booking-prerequisites';
import { queuePrerequisitesMigration } from './004-queue-prerequisites';
import { operationalCalendarPrerequisitesMigration } from './005-operational-calendar-prerequisites';
import { treasuryMovementRegistryMigration } from './006-treasury-movement-registry';
import { bookingHoldKeyMigration } from './007-booking-hold-key';
import { insCashMoveSalesGuardMigration } from './008-ins-cash-move-sales-guard';
import { commercialSubscriptionTenantAppsMigration } from './009-commercial-subscription-tenant-apps';
import { masterDataTenancyMigration } from './010-master-data-tenancy';
import { tenantBrandProfileMigration } from './011-tenant-brand-profile';
import { messagingTenancyMigration } from './012-messaging-tenancy';
import { publicSelfServiceSignupMigration } from './013-public-self-service-signup';
import { tenantPlanRequestsMigration } from './014-tenant-plan-requests';
import { modularCommercialDraftsMigration } from './015-modular-commercial-drafts';
import { modularDraftSelectionCatalogMigration } from './016-modular-draft-selection-catalog';
import { modularQuoteRequestsMigration } from './017-modular-quote-requests';
import { modularInquiryReviewsMigration } from './018-modular-inquiry-reviews';
import { tariffResearchReviewMigration } from './019-tariff-research-review';
import { employeeLateDeductionMigration } from './020-employee-late-deduction';
import { bookingCashierHandoffMigration } from './021-booking-cashier-handoff';
import { retailProductCatalogMigration } from './022-retail-product-catalog';
import { referralDiscountMigration } from './023-referral-discounts';
import { posSaleIdempotencyMigration } from './024-pos-sale-idempotency';
import { cutClubMemberWalletMigration } from './026-cut-club-member-wallet';
import { customerEducationOccupationProfileMigration } from './025-customer-education-occupation-profile';
import { cutOfferOperationsMigration } from './029-cut-offer-operations';
import { cutEducationCatalogMigration } from './028-cut-education-catalog';
import { cutOfferCampaignMigration } from './027-cut-offer-campaign';
import { referralCreditRestorationMigration } from './038-referral-credit-restoration';
import { referralProgramCreditMigration } from './037-referral-program-credit';
import { referralProgramVoucherMigration } from './036-referral-program-vouchers';
import { referralProgramAllocationMigration } from './035-referral-program-allocation';
import { referralProgramLifecycleMigration } from './034-referral-program-lifecycle';
import { referralProgramDraftsMigration } from './033-referral-program-drafts';
import { posSaleInvoiceHistoryMigration } from './031-pos-sale-invoice-history';
import { drvoModuleRequiredMigrationsFromManifest } from '../../../src/platform/drvo/moduleManifest';

/** Ordered DRVO migration manifest — single source of truth for migration order. */
export const DRVO_MIGRATIONS: DrvoMigrationDefinition[] = [
  platformCoreMigration,
  platformBootstrapMigration,
  bookingPrerequisitesMigration,
  queuePrerequisitesMigration,
  operationalCalendarPrerequisitesMigration,
  treasuryMovementRegistryMigration,
  bookingHoldKeyMigration,
  insCashMoveSalesGuardMigration,
  commercialSubscriptionTenantAppsMigration,
  masterDataTenancyMigration,
  tenantBrandProfileMigration,
  messagingTenancyMigration,
  publicSelfServiceSignupMigration,
  tenantPlanRequestsMigration,
  modularCommercialDraftsMigration,
  modularDraftSelectionCatalogMigration,
  modularQuoteRequestsMigration,
  modularInquiryReviewsMigration,
  tariffResearchReviewMigration,
  employeeLateDeductionMigration,
  bookingCashierHandoffMigration,
  retailProductCatalogMigration,
  referralDiscountMigration,
  posSaleIdempotencyMigration,
  customerEducationOccupationProfileMigration,
  cutClubMemberWalletMigration,
  cutOfferCampaignMigration,
  cutEducationCatalogMigration,
  cutOfferOperationsMigration,
  posSaleInvoiceHistoryMigration,
  referralProgramDraftsMigration,
  referralProgramLifecycleMigration,
  referralProgramAllocationMigration,
  referralProgramVoucherMigration,
  referralProgramCreditMigration,
  referralCreditRestorationMigration,
];

export function assertDrvoMigrationManifestValid(): void {
  const ids = new Set<number>();
  const keys = new Set<string>();
  for (const m of DRVO_MIGRATIONS) {
    if (ids.has(m.migrationId)) {
      throw new Error(`Duplicate DRVO migration id: ${m.migrationId}`);
    }
    if (keys.has(m.migrationKey)) {
      throw new Error(`Duplicate DRVO migration key: ${m.migrationKey}`);
    }
    ids.add(m.migrationId);
    keys.add(m.migrationKey);
    if (!m.control) {
      throw new Error(`Migration ${m.migrationKey} must declare production control metadata`);
    }
    if (!['LOW', 'MEDIUM', 'HIGH'].includes(m.control.risk)) {
      throw new Error(`Migration ${m.migrationKey} has invalid risk ${m.control.risk}`);
    }
    if (!m.control.rollbackStrategy.trim()) {
      throw new Error(`Migration ${m.migrationKey} must declare a rollback strategy`);
    }
    for (const dep of m.dependencies) {
      const depDef = DRVO_MIGRATIONS.find((x) => x.migrationKey === dep);
      if (!depDef) {
        throw new Error(`Migration ${m.migrationKey} has unknown dependency ${dep}`);
      }
      if (depDef.migrationId >= m.migrationId) {
        throw new Error(
          `Migration ${m.migrationKey} dependency ${dep} must appear earlier in manifest`,
        );
      }
    }
  }
  // Integrated candidate #515 reserves 030 (partner overrides) and 032 (moderation).
  // Do not reuse these identities on the narrower referral branch.
  const reservedMigrationIds = new Set([30, 32]);
  let expected = 1;
  for (let i = 0; i < DRVO_MIGRATIONS.length; i++) {
    const actual = DRVO_MIGRATIONS[i]!.migrationId;
    while (expected < actual && reservedMigrationIds.has(expected)) expected++;
    if (actual !== expected) {
      throw new Error(`DRVO migration ids must be contiguous except reserved IDs 30 and 32 (gap at index ${i})`);
    }
    expected++;
  }
}

/**
 * Module → required migration keys.
 * Derived from source-controlled moduleManifest (not a second hand-maintained map).
 */
export function getDrvoModuleRequiredMigrations(): Record<string, string[]> {
  return drvoModuleRequiredMigrationsFromManifest();
}
