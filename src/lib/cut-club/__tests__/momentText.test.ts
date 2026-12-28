import { describe, expect, it } from 'vitest';
import { buildMomentMessage, gemsLabel, tierUpLine } from '../moments/momentText';

describe('CUT CLUB moment text', () => {
  it('friend paid a first visit with the code', () => {
    expect(buildMomentMessage({ friendFirstVisit: { coins: 25, gems: 1 }, balance: { coins: 195, gems: 2 } })).toBe(
      '🔥 صاحبك جه CUT بكودك! نزلك 25 كوين و💎 جوهرة\n💰 رصيدك دلوقتي 195 كوين و💎 جوهرتين',
    );
  });
  it('friend came back', () => {
    expect(buildMomentMessage({ friendCameBack: { coins: 15 }, balance: { coins: 60, gems: null } })).toBe(
      '👊 صاحبك رجع زيارة تانية، نزلك 15 كوين كمان\n💰 رصيدك دلوقتي 60 كوين',
    );
  });
  it('merges a first visit, a milestone and a new tier into one message', () => {
    expect(buildMomentMessage({
      friendFirstVisit: { coins: 25, gems: 1 },
      milestones: [{ size: 10, coins: 0, gems: 1, titleAr: 'صانع شبكة' }],
      newTierName: 'Gold',
      balance: { coins: 420, gems: 10 },
    })).toBe([
      '🔥 صاحبك جه CUT بكودك! نزلك 25 كوين و💎 جوهرة',
      '🏆 شبكتك وصلت 10 أشخاص! بقيت صانع شبكة وخدت 💎 جوهرة',
      '👑 ومبروك، بقيت Gold في CUT CLUB',
      '💰 رصيدك دلوقتي 420 كوين و💎 10 جواهر',
    ].join('\n'));
  });
  it('milestone wording for big networks and coins only', () => {
    expect(buildMomentMessage({ milestones: [{ size: 5, coins: 25, gems: 0, titleAr: null }] })).toBe('🏆 شبكتك وصلت 5 أشخاص! خدت 25 كوين');
    expect(buildMomentMessage({ milestones: [{ size: 50, coins: 100, gems: 5, titleAr: 'أسطورة CUT' }] })).toBe(
      '🏆 شبكتك وصلت 50 شخص! بقيت أسطورة CUT وخدت 100 كوين و💎 5 جواهر',
    );
  });
  it('says nothing when nothing was earned', () => {
    expect(buildMomentMessage({})).toBeNull();
    expect(buildMomentMessage({ friendFirstVisit: { coins: 0, gems: 0 }, friendCameBack: { coins: 0 }, balance: { coins: 10, gems: 0 } })).toBeNull();
  });
  it('labels', () => {
    expect([1, 2, 3, 10, 11].map(gemsLabel)).toEqual(['جوهرة', 'جوهرتين', '3 جواهر', '10 جواهر', '11 جوهرة']);
    expect(tierUpLine('Silver', false)).toBe('👑 مبروك، بقيت Silver في CUT CLUB');
  });
});
