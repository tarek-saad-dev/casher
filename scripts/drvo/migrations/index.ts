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
import { agentToolStorageMigration } from './030-agent-tool-storage';
import { agentToolActorMigration } from './031-agent-tool-actor';
import { cutEducationCatalogMigration } from './028-cut-education-catalog';
import { cutOfferCampaignMigration } from './027-cut-offer-campaign';
import { referralCreditRestorationMigration } from './048-referral-credit-restoration';
import { cutClubRewardCommandMigration } from './049-cut-club-reward-command';
import { cutClubRewardPricingV2Migration } from './050-cut-club-reward-pricing-v2';
import { cutClubMysteryBoxMigration } from './051-cut-club-mystery-box';
import { cutClubReferralTreeMigration } from './052-cut-club-referral-tree';
import { referralProgramCreditMigration } from './047-referral-program-credit';
import { referralProgramVoucherMigration } from './046-referral-program-vouchers';
import { referralProgramAllocationMigration } from './045-referral-program-allocation';
import { referralProgramLifecycleMigration } from './044-referral-program-lifecycle';
import { referralProgramDraftsMigration } from './043-referral-program-drafts';
import { partnersOverridesMigration } from './040-partners-overrides';
import { cutClubMemberModerationMigration } from './042-cut-club-member-moderation';
import { posSaleInvoiceHistoryMigration } from './041-pos-sale-invoice-history';
import { casherAccountingAdditiveMigration } from './053-casher-accounting-additive';
import { bookingOffersMigration } from './054-booking-offers';
import { employeeExpensePolicyMigration } from './055-employee-expense-policy';
import { branchDayHoursMigration } from './056-branch-day-hours';
import { appointmentChangeLogMigration } from './057-appointment-change-log';
import { bookingOfferEventsMigration } from './058-booking-offer-events';
import { cutPassMigration } from './059-cut-pass';
import { cutClubSchoolsMigration } from './060-cut-club-schools';
import { cutStoreCommerceMigration } from './061-cut-store-commerce';
import { categoryBilingualNamesMigration } from './062-category-bilingual-names';
import { bookingRecommendationRankMigration } from './063-booking-recommendation-rank';
import { bookingBarberDisplayNamesMigration } from './064-booking-barber-display-names';
import { cutStoreSalonLinkMigration } from './065-cut-store-salon-link';
import { cutPassRequestsMigration } from './066-cut-pass-requests';
import { historicalDeduction47302EventMigration } from './067-historical-deduction-47302-event';
import { partnerManagementFeeMigration } from './068-partner-management-fee';
import { queueTicketDurationMigration } from './069-queue-ticket-duration';
import { unifiedExpenseEvidenceMigration } from './070-unified-employee-expense-evidence';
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
  agentToolStorageMigration,
  agentToolActorMigration,
  partnersOverridesMigration,
  posSaleInvoiceHistoryMigration,
  cutClubMemberModerationMigration,
  referralProgramDraftsMigration,
  referralProgramLifecycleMigration,
  referralProgramAllocationMigration,
  referralProgramVoucherMigration,
  referralProgramCreditMigration,
  referralCreditRestorationMigration,
  cutClubRewardCommandMigration,
  cutClubRewardPricingV2Migration,
  cutClubMysteryBoxMigration,
  cutClubReferralTreeMigration,
  casherAccountingAdditiveMigration,
  bookingOffersMigration,
  employeeExpensePolicyMigration,
  branchDayHoursMigration,
  appointmentChangeLogMigration,
  bookingOfferEventsMigration,
  cutPassMigration,
  cutClubSchoolsMigration,
  cutStoreCommerceMigration,
  categoryBilingualNamesMigration,
  bookingRecommendationRankMigration,
  bookingBarberDisplayNamesMigration,
  cutStoreSalonLinkMigration,
  cutPassRequestsMigration,
  historicalDeduction47302EventMigration,
  partnerManagementFeeMigration,
  queueTicketDurationMigration,
  unifiedExpenseEvidenceMigration,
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
  // Production applied 030 (agent-tool-storage) and 031 (agent-tool-actor), so the unified
  // referral set moved to 040-048. 032-039 stay reserved: 039 for booking marketing attribution
  // (#606), and 032-038 retired with the old referral numbering. Any other gap fails.
  const reservedMigrationIds = new Set([32, 33, 34, 35, 36, 37, 38, 39]);
  let expected = 1;
  for (let i = 0; i < DRVO_MIGRATIONS.length; i++) {
    const actual = DRVO_MIGRATIONS[i]!.migrationId;
    while (expected < actual && reservedMigrationIds.has(expected)) expected++;
    if (actual !== expected) {
      throw new Error(`DRVO migration ids must be contiguous except reserved IDs 32-39 (gap at index ${i})`);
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
