import { describe, expect, it } from 'vitest';
import { buildSaleReceiptCoinsText } from '../saleReceiptCoinsText';

describe('buildSaleReceiptCoinsText', () => {
  it('names the coins earned and the balance', () => {
    expect(buildSaleReceiptCoinsText({ coinsEarned: 27, balance: 312 })).toBe(
      '🎁 هديتك من CUT CLUB: كسبت 27 كوين من الزيارة دي\n💰 رصيدك دلوقتي 312 كوين، تقدر تبدّلهم بمكافآت من متجر CUT CLUB',
    );
  });
  it('keeps only the earned line when the balance is unknown or inconsistent', () => {
    expect(buildSaleReceiptCoinsText({ coinsEarned: 25, balance: null })).toBe('🎁 هديتك من CUT CLUB: كسبت 25 كوين من الزيارة دي');
    expect(buildSaleReceiptCoinsText({ coinsEarned: 25, balance: 10 })).toBe('🎁 هديتك من CUT CLUB: كسبت 25 كوين من الزيارة دي');
  });
  it('adds nothing when no coins were earned or the number is not a whole count', () => {
    expect(buildSaleReceiptCoinsText(null)).toBeNull();
    expect(buildSaleReceiptCoinsText({ coinsEarned: 0, balance: 100 })).toBeNull();
    expect(buildSaleReceiptCoinsText({ coinsEarned: -5, balance: 100 })).toBeNull();
    expect(buildSaleReceiptCoinsText({ coinsEarned: 2.5, balance: 100 })).toBeNull();
  });
});
