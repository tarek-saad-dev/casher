import { describe, expect, it } from 'vitest';
import { restoreDurationSql } from '../restoreDurationSql';

describe('restored booking duration query', () => {
  it('uses no STRING_SPLIT and lets only positive whole ids into the query', () => {
    const q = restoreDurationSql([12, '7', 12, 0, -3, 1.5, 'x;DROP', null]);
    expect(q).toBe('SELECT COALESCE(SUM(DurationMinutes), 30) AS totalDuration FROM [dbo].[TblServices] WHERE ProID IN (12,7)');
    expect(q).not.toMatch(/STRING_SPLIT/i);
  });
  it('skips the query when there is no service', () => {
    expect(restoreDurationSql([])).toBeNull();
    expect(restoreDurationSql([0, 'a'])).toBeNull();
  });
});
