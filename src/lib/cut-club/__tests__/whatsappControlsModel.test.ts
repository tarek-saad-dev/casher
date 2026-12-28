import { describe, expect, it } from 'vitest';
import { effectiveControls, parseControlPatch, switchesFromRows } from '../whatsappControlsModel';

describe('CUT CLUB WhatsApp controls', () => {
  it('a switch nobody touched is on, 0 is off', () => {
    expect(switchesFromRows([{ Name: 'CutClubWa.Milestone', Value: 0 }, { Name: 'CutClubWa.TierUp', Value: '1.00' }])).toEqual({
      receiptCoins: true, friendFirstVisit: true, friendCameBack: true, milestone: false, tierUp: true,
    });
  });
  it('goes out only with the server flag and the switch both on', () => {
    const sw = switchesFromRows([{ Name: 'CutClubWa.FriendCameBack', Value: 0 }]);
    expect(effectiveControls(sw, { CUT_CLUB_RECEIPT_COINS_ENABLED: 'true' })).toEqual({
      receiptCoins: true, friendFirstVisit: false, friendCameBack: false, milestone: false, tierUp: false,
    });
    expect(effectiveControls(sw, { CUT_CLUB_RECEIPT_COINS_ENABLED: 'true', CUT_CLUB_MOMENTS_WHATSAPP_ENABLED: 'true' })).toEqual({
      receiptCoins: true, friendFirstVisit: true, friendCameBack: false, milestone: true, tierUp: true,
    });
  });
  it('takes only known switches with true or false', () => {
    expect(parseControlPatch({ milestone: false })).toEqual({ milestone: false });
    expect(parseControlPatch({ milestone: 'no' })).toBeNull();
    expect(parseControlPatch({ other: true })).toBeNull();
    expect(parseControlPatch({})).toBeNull();
    expect(parseControlPatch([])).toBeNull();
  });
});
