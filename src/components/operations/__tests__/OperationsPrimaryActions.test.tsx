// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OperationsPrimaryActions } from '../OperationsPrimaryActions';

afterEach(cleanup);

function setup(options: { quickQueueLoading?: boolean; quick?: boolean } = {}) {
  const onCreateQueue = vi.fn();
  const onFindNearestQueue = vi.fn();
  const onQuickQueue = vi.fn();
  const onCreateBooking = vi.fn();
  render(<OperationsPrimaryActions
    onCreateQueue={onCreateQueue}
    onFindNearestQueue={onFindNearestQueue}
    onQuickQueue={options.quick === false ? undefined : onQuickQueue}
    quickQueueLoading={options.quickQueueLoading}
    onCreateBooking={onCreateBooking}
  />);
  return { onCreateQueue, onFindNearestQueue, onQuickQueue, onCreateBooking };
}

function openQueue() {
  fireEvent.keyDown(screen.getByRole('button', { name: 'الدور' }), { key: 'Enter' });
}

describe('operations primary actions', () => {
  it('exposes two entry points and opens booking directly', () => {
    const callbacks = setup();
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'الحجز' }));
    expect(callbacks.onCreateBooking).toHaveBeenCalledOnce();
    expect(callbacks.onCreateQueue).not.toHaveBeenCalled();
  });

  it.each([
    ['إنشاء دور', 'onCreateQueue'],
    ['إيجاد أقرب دور', 'onFindNearestQueue'],
    ['دور سريع', 'onQuickQueue'],
  ] as const)('only runs %s once the option is selected', (label, action) => {
    const callbacks = setup();
    openQueue();
    expect(callbacks[action]).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    expect(callbacks[action]).toHaveBeenCalledOnce();
    expect(callbacks.onCreateBooking).not.toHaveBeenCalled();
  });

  it('hides unavailable quick issue and keeps the other queue actions', () => {
    setup({ quick: false });
    openQueue();
    expect(screen.queryByRole('menuitem', { name: 'دور سريع' })).toBeNull();
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
  });

  it('disables repeat quick issue while a request is pending', () => {
    const callbacks = setup({ quickQueueLoading: true });
    openQueue();
    const item = screen.getByRole('menuitem', { name: /جارٍ/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item);
    expect(callbacks.onQuickQueue).not.toHaveBeenCalled();
  });
});
