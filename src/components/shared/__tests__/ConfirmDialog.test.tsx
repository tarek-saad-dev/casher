// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from '../ConfirmDialog';

afterEach(cleanup);

describe('ConfirmDialog', () => {
  it('keeps confirm disabled until a required reason is typed, then passes it trimmed', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        open
        title="حذف المصروف #5؟"
        destructive
        reasonLabel="سبب الحذف (مطلوب)"
        onConfirm={onConfirm}
        onCancel={() => {}}
      />,
    );
    const confirm = screen.getByRole('button', { name: 'تأكيد' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('سبب الحذف (مطلوب)'), { target: { value: '  خطأ إدخال  ' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith('خطأ إدخال');
  });

  it('confirms immediately without a reason field and blocks while confirming', () => {
    const onConfirm = vi.fn();
    const { rerender } = render(
      <ConfirmDialog open title="متابعة؟" onConfirm={onConfirm} onCancel={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد' }));
    expect(onConfirm).toHaveBeenCalledWith('');

    rerender(<ConfirmDialog open title="متابعة؟" confirming onConfirm={onConfirm} onCancel={() => {}} />);
    expect((screen.getByRole('button', { name: 'جاري التنفيذ…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'إلغاء' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
