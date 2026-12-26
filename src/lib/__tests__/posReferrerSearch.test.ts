import {describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
vi.mock('@/lib/db',()=>({getPool:vi.fn(),sql:{}}));
import {parseReferrerQuery,phoneLast4} from '@/lib/referrals/posReferrerSearch';

describe('cashier finds the referring friend by phone or name',()=>{
  it('reads a phone in any common form and matches its last 10 digits',()=>{
    expect(parseReferrerQuery('01001234567')).toEqual({kind:'phone',digits:'1001234567'});
    expect(parseReferrerQuery('+20 100-123-4567')).toEqual({kind:'phone',digits:'1001234567'});
    expect(parseReferrerQuery('٠١٠٠١٢٣٤٥٦٧')).toEqual({kind:'phone',digits:'1001234567'});
  });
  it('reads a name of 3+ letters and strips LIKE wildcards',()=>{
    expect(parseReferrerQuery('  أحمد   علي ')).toEqual({kind:'name',text:'أحمد علي'});
    expect(parseReferrerQuery('a%b_c')).toEqual({kind:'name',text:'abc'});
  });
  it('refuses short or mixed input',()=>{
    expect(parseReferrerQuery('01')).toBeNull();
    expect(parseReferrerQuery('ab')).toBeNull();
    expect(parseReferrerQuery('ahmed 0100')).toBeNull();
    expect(parseReferrerQuery(null)).toBeNull();
  });
  it('shows only the last 4 digits of a phone',()=>{
    expect(phoneLast4('0100 123 4567')).toBe('4567');
    expect(phoneLast4(null)).toBeNull();
  });
});
