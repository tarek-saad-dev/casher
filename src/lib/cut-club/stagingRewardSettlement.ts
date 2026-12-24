/**
 * CUT CLUB — staging-only secure Coins settlement adapted for CURRENT verified OTP sessions.
 *
 * Only staging-only route access; production fails closed both at route and SQL transaction.
 * Uses the current CUT CLUB revocable SQL OTP member session, not old auth adapters.
 * All balance/stock/ledger/voucher/idempotency writes MUST share ONE SQL
 * SERIALIZABLE transaction (rollback on any failure).
 *
 * Production purchase must stay OFF pending real SQL acceptance and POS voucher claim.
 */
import { randomBytes, randomInt } from "node:crypto";
import { getCutClubSession } from "./memberOtp";
import { pickPrize, MAX_BOX_PRIZES, MAX_PRIZE_WEIGHT, type BoxPrize } from "./mysteryBox";

/** Default mystery box draw: a uniform whole number in [0,total) from the OS cryptographic source. */
export function cryptoDrawIndex(total: number): number {
  if (!Number.isSafeInteger(total) || total < 1 || total > MAX_BOX_PRIZES * MAX_PRIZE_WEIGHT) throw Error("BOX_DRAW_TOTAL_INVALID");
  return randomInt(0, total);
}

export type RewardOwner = Readonly<{ tenantId: string; customerId: number; branchId: number }>;
export type RewardItemForPurchase = Readonly<{
  itemId: number;
  priceCoins: number;
  isActive: boolean;
  requiresTierRank: number;
  unlimitedStock: boolean;
  expiresAfterDays: number | null;
  /** Rewards v2: whole gems, 0 when the reward costs coins only. */
  priceGems?: number;
  /** Mystery box: paid in coins only; the voucher is for a prize drawn inside the transaction. */
  isMysteryBox?: boolean;
}>;
/** Rewards v2: gems earned (achievements) and gems already spent on rewards, read under the spend lock. */
export type MemberGemsForPurchase = Readonly<{ earned: number; spent: number }>;
export type MemberBalanceForPurchase = Readonly<{
  clientLoyaltyId: number;
  balanceCoins: number;
  tierRank: number;
}>;
export type PurchaseReceipt = Readonly<{
  itemId: number;
  inventoryId: number;
  coinsCharged: number;
  balanceAfter: number;
  /** Only exposed to trusted authenticated server caller after commit. */
  voucherCode: string;
  /** Rewards v2 only, present when the reward cost gems. */
  gemsCharged?: number;
  gemsAfter?: number;
  /** Mystery box only: the prize the box gave. The voucher is for this reward. */
  prize?: Readonly<{ itemId: number; nameAr: string; kind: BoxPrize["kind"]; discountPercent: number | null }>;
}>;
export type StoredPurchaseCommand = Readonly<{
  itemId: number;
  receipt: PurchaseReceipt;
}>;

export type RewardIntentBinding = Readonly<{accountId:string;requestKey:string;itemId:number;expectedCoins:number}>;

export interface RewardPurchaseTransaction {
  /** Optional only for isolated legacy contract tests; the public route MUST require it. */
  authorizeIntent?(owner:RewardOwner,token:unknown,binding:RewardIntentBinding,allowCommittedReplay:boolean):Promise<boolean>;
  /** Exclusive transaction-scoped lock keyed on owner, serializes spend. */
  lockMember(owner: RewardOwner): Promise<boolean>;
  /** Revalidate the exact opaque session and linked owner on the transaction connection. */
  authorizeSession(owner: RewardOwner, token: unknown): Promise<boolean>;
  findCommand(owner: RewardOwner, idempotencyKey: string): Promise<StoredPurchaseCommand | null>;
  findPublishedItem(owner: RewardOwner, itemId: number): Promise<RewardItemForPurchase | null>;
  lockMemberBalance(owner: RewardOwner): Promise<MemberBalanceForPurchase | null>;
  /** Rewards v2. Absent on ports that cannot spend gems: a reward priced in gems is then refused. */
  lockMemberGems?(owner: RewardOwner): Promise<MemberGemsForPurchase | null>;
  /** Mystery box. Locks and returns the box's prizes that are in stock now. Absent: boxes are refused. */
  lockBoxPrizes?(owner: RewardOwner, boxItemId: number): Promise<readonly BoxPrize[] | null>;
  reserveOneStock(owner: RewardOwner, itemId: number): Promise<boolean>;
  debitCoins(owner: RewardOwner, loyaltyId: number, amount: number): Promise<{ before: number; after: number } | null>;
  createLedger(owner: RewardOwner, input: Readonly<{
    clientLoyaltyId: number; itemId: number; before: number; after: number;
    priceCoins: number; idempotencyKey: string;
  }>): Promise<boolean>;
  createOwnedVoucher(owner: RewardOwner, input: Readonly<{
    itemId: number; priceCoins: number; voucherCode: string; expiresAt: Date | null;
  }>): Promise<number | null>;
  recordCommand(owner: RewardOwner, idempotencyKey: string, receipt: PurchaseReceipt, accountId?:string): Promise<boolean>;
}
export interface RewardPurchasePort {
  /** MUST rollback on throws, commit on successful callback return, and use SERIALIZABLE. */
  serializable<T>(work: (tx: RewardPurchaseTransaction) => Promise<T>): Promise<T>;
}

export type PurchaseOutcome =
  | Readonly<{ ok: true; replayed: boolean; receipt: PurchaseReceipt }>
  | Readonly<{ ok: false; reason: "unavailable" }>;
const failed = (): PurchaseOutcome => ({ ok: false, reason: "unavailable" });
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const uuid = (v: unknown): v is string => typeof v === "string" &&
  /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(v);
const idem = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(v);
const wholeGems = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 1000;
const coin = (v: unknown): v is number => typeof v === "number" &&
  Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER / 100 &&
  Number(v.toFixed(2)) === v;

function expiry(days: number | null, nowSeconds: number): Date | null {
  if (days === null) return null;
  if (!Number.isSafeInteger(days) || days <= 0 || days > 3650) throw Error("INVALID_EXPIRY");
  const date = new Date((nowSeconds + days * 86400) * 1000);
  if (!Number.isFinite(date.getTime())) throw Error("INVALID_EXPIRY");
  return date;
}

/**
 * The caller CANNOT override customer ID. The only customer identity comes
 * from a server-validated, persisted, revocable session. The branchId MUST
 * come from an authoritative branch↔tenant mapping, NOT URL/body input.
 */
export async function purchaseRewardWithVerifiedSession(input: Readonly<{
  enabled: boolean;
  trustedTenantId: string;
  trustedBranchId: number;
  cookieToken: unknown;
  nowSeconds: number;
  itemId: number;
  idempotencyKey: string;
  /** Client consent only; the actual debit is always priced by locked SQL catalog. */
  expectedCoins: number;
  /** Rewards v2 consent for the gems price; 0 or absent for a coins-only reward. */
  expectedGems?: number;
  /** Confirms the SAME SQL connection is staging-only BEFORE owner verification. */
  stageReady: () => Promise<boolean>;
  verifyOwnedCustomerAndBranch: (owner: RewardOwner) => Promise<boolean>;
  port: RewardPurchasePort;
  requirePreparedIntent?: boolean;
  /** Mystery box draw source, for tests only. Defaults to crypto.randomInt. */
  drawIndex?: (total: number) => number;
}>): Promise<PurchaseOutcome> {
  const expectedGems = input.expectedGems ?? 0;
  if (input.enabled !== true || !uuid(input.trustedTenantId) ||
      !positive(input.trustedBranchId) || !positive(input.itemId) ||
      !positive(input.nowSeconds) || !idem(input.idempotencyKey) ||
      !coin(input.expectedCoins) || !wholeGems(expectedGems) ||
      (input.expectedCoins <= 0 && expectedGems <= 0)) return failed();
  // The staging flag alone is NOT sufficient: require an authoritative
  // database/login identity before accepting a transaction.
  try {
    if(!await input.stageReady())return failed();
  } catch { return failed(); }
  const session = await getCutClubSession(input.cookieToken);
  if (!session || session.linkStatus !== 'ACTIVE' ||
      !positive(session.legacyClientId) ||
      session.tenantId.toLowerCase() !== input.trustedTenantId.toLowerCase())
    return failed();
  const owner: RewardOwner = Object.freeze({
    tenantId: session.tenantId,
    customerId: session.legacyClientId,
    branchId: input.trustedBranchId,
  });
  const binding:RewardIntentBinding|null=input.requirePreparedIntent===true
    ? {accountId:session.accountId,requestKey:input.idempotencyKey,itemId:input.itemId,expectedCoins:input.expectedCoins}
    : null;
  if(binding&&!uuid(binding.accountId))return failed();
  try {
    if (await input.verifyOwnedCustomerAndBranch(owner) !== true) return failed();
    return await input.port.serializable(async tx => {
      if (!await tx.lockMember(owner)) throw Error("CUT_LOCK_UNAVAILABLE");
      if (!await tx.authorizeSession(owner, input.cookieToken)) throw Error("CUT_SESSION_CHANGED");
      // Authorize owner/price/key/branch under the SAME lock before even reading a receipt.
      if(binding&&(!tx.authorizeIntent||!await tx.authorizeIntent(owner,input.cookieToken,binding,true)))
        throw Error('CUT_INTENT_REQUIRED');
      const previous = await tx.findCommand(owner, input.idempotencyKey);
      if (previous) {
        if (previous.itemId !== input.itemId || previous.receipt.coinsCharged !== input.expectedCoins ||
            (previous.receipt.gemsCharged ?? 0) !== expectedGems) throw Error("CUT_IDEMPOTENCY_CONFLICT");
        if (!await tx.authorizeSession(owner, input.cookieToken)) throw Error("CUT_SESSION_CHANGED");
        return { ok: true, replayed: true, receipt: previous.receipt } as const;
      }
      if(binding&&(!tx.authorizeIntent||!await tx.authorizeIntent(owner,input.cookieToken,binding,false)))
        throw Error('CUT_INTENT_EXPIRED');
      const item = await tx.findPublishedItem(owner, input.itemId);
      const member = await tx.lockMemberBalance(owner);
      const priceGems = item?.priceGems ?? 0;
      if (!item || !member || !item.isActive || item.itemId !== input.itemId ||
          !positive(member.clientLoyaltyId) || !positive(member.tierRank) ||
          !positive(item.requiresTierRank) ||
          !coin(item.priceCoins) || item.priceCoins !== input.expectedCoins ||
          !wholeGems(priceGems) || priceGems !== expectedGems ||
          (item.priceCoins <= 0 && priceGems <= 0) ||
          !coin(member.balanceCoins) || member.balanceCoins < item.priceCoins ||
          member.tierRank < item.requiresTierRank) throw Error("CUT_NOT_ELIGIBLE");
      // A box is paid in coins only, from counted stock, and must hold at least one prize in stock.
      let prize: BoxPrize | null = null;
      if (item.isMysteryBox === true) {
        if (priceGems !== 0 || item.priceCoins <= 0 || item.unlimitedStock || !tx.lockBoxPrizes) throw Error("CUT_NOT_ELIGIBLE");
        const prizes = await tx.lockBoxPrizes(owner, item.itemId);
        if (!prizes || prizes.some(p => !positive(p.prizeItemId) || p.prizeItemId === item.itemId)) throw Error("CUT_BOX_UNAVAILABLE");
        prize = pickPrize(prizes, input.drawIndex ?? cryptoDrawIndex);
        if (!prize) throw Error("CUT_BOX_EMPTY");
      }
      // Gems are checked under the same owner lock as coins, so two purchases can never spend the same gem.
      let gemsAfter: number | null = null;
      if (priceGems > 0) {
        const wallet = tx.lockMemberGems ? await tx.lockMemberGems(owner) : null;
        if (!wallet || !Number.isSafeInteger(wallet.earned) || !Number.isSafeInteger(wallet.spent) ||
            wallet.earned < 0 || wallet.spent < 0) throw Error("CUT_GEMS_UNAVAILABLE");
        const available = Math.max(0, wallet.earned - wallet.spent);
        if (available < priceGems) throw Error("CUT_NOT_ELIGIBLE");
        gemsAfter = available - priceGems;
      }

      // Reserve stock before spending. A failure MUST roll back entire transaction.
      if (!item.unlimitedStock && !await tx.reserveOneStock(owner, input.itemId))
        throw Error("CUT_STOCK_UNAVAILABLE");
      // The prize comes out of its own counted stock in the same transaction.
      if (prize && !await tx.reserveOneStock(owner, prize.prizeItemId)) throw Error("CUT_BOX_PRIZE_STOCK");
      // A gems-only reward moves no coins: no debit and no coins ledger row.
      let balanceAfter = member.balanceCoins;
      if (item.priceCoins > 0) {
        const debit = await tx.debitCoins(owner, member.clientLoyaltyId, item.priceCoins);
        if (!debit || !coin(debit.before) || !coin(debit.after) ||
            debit.after !== Number((debit.before - item.priceCoins).toFixed(2)) ||
            debit.before !== member.balanceCoins) throw Error("CUT_WALLET_CHANGED");
        if (!await tx.createLedger(owner, {
          clientLoyaltyId: member.clientLoyaltyId,
          itemId: input.itemId, before: debit.before, after: debit.after,
          priceCoins: item.priceCoins, idempotencyKey: input.idempotencyKey,
        })) throw Error("CUT_LEDGER_FAILED");
        balanceAfter = debit.after;
      }

      // Generated server-side, never a predictable clientId-based voucher.
      const voucherCode = "CUT-" + randomBytes(20).toString("hex").toUpperCase();
      const inventoryId = await tx.createOwnedVoucher(owner, {
        itemId: prize ? prize.prizeItemId : item.itemId, priceCoins: item.priceCoins, voucherCode,
        expiresAt: expiry(prize ? (prize.expiresAfterDays ?? item.expiresAfterDays) : item.expiresAfterDays, input.nowSeconds),
      });
      if (!positive(inventoryId)) throw Error("CUT_VOUCHER_FAILED");
      const receipt: PurchaseReceipt = Object.freeze({
        itemId: item.itemId, inventoryId,
        coinsCharged: item.priceCoins, balanceAfter, voucherCode,
        ...(priceGems > 0 && gemsAfter !== null ? { gemsCharged: priceGems, gemsAfter } : {}),
        ...(prize ? { prize: Object.freeze({ itemId: prize.prizeItemId, nameAr: prize.nameAr, kind: prize.kind, discountPercent: prize.discountPercent }) } : {}),
      });
      // Record the purchasing account whenever the session carries one (production has no intent binding).
      const purchaseAccountId=binding?.accountId??(uuid(session.accountId)?session.accountId:undefined);
      if (!await tx.recordCommand(owner, input.idempotencyKey, receipt,purchaseAccountId))
        throw Error("CUT_SETTLEMENT_NOT_RECORDED");
      // Fresh spend must still have valid explicit consent at commit, even if the command was inserted.
      if(binding&&(!tx.authorizeIntent||!await tx.authorizeIntent(owner,input.cookieToken,binding,false)))
        throw Error('CUT_INTENT_EXPIRED');
      // Locks protect session/owner state; recheck expiry again just before commit.
      if (!await tx.authorizeSession(owner, input.cookieToken)) throw Error("CUT_SESSION_CHANGED");
      return { ok: true, replayed: false, receipt } as const;
    });
  } catch {
    return failed();
  }
}
