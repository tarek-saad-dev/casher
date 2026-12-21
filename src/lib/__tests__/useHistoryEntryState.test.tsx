// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useHistoryEntryState } from '../useHistoryEntryState';

describe('useHistoryEntryState', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState({ __drvoScrollKey: 'entry-a' }, '', '/income/pos');
  });

  it('restores value on remount under the same history entry (Back to POS)', () => {
    const first = renderHook(() =>
      useHistoryEntryState<string>('pos-service-category', 'hot'),
    );
    act(() => first.result.current[1]('all'));
    first.unmount();

    const second = renderHook(() =>
      useHistoryEntryState<string>('pos-service-category', 'hot'),
    );
    expect(second.result.current[0]).toBe('all');
  });

  it('rejects invalid stored values', () => {
    window.sessionStorage.setItem(
      'drvo-history-entry-ui-state',
      JSON.stringify({ 'e:entry-a': { 'pos-catalog-tab': 'bogus' } }),
    );
    const { result } = renderHook(() =>
      useHistoryEntryState<'services' | 'packages'>(
        'pos-catalog-tab',
        'services',
        (v): v is 'services' | 'packages' => v === 'services' || v === 'packages',
      ),
    );
    expect(result.current[0]).toBe('services');
  });
});
