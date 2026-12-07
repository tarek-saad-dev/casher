// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode, ComponentProps } from 'react';
import Page from '../store/page';

vi.mock('@/components/cut-club/PageHeader', () => ({ default: ({ title, actions }: { title: string; actions: ReactNode }) => <header>{title}{actions}</header> }));
vi.mock('@/components/cut-club/PremiumCard', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/cut-club/EmptyState', () => ({ default: ({ title }: { title: string }) => <p>{title}</p> }));
vi.mock('@/components/cut-club/LoadingSkeleton', () => ({ CardSkeleton: () => <p>Loading</p> }));
vi.mock('@/components/cut-club/TierBadge', () => ({ default: () => null }));
vi.mock('@/components/ui/button', () => ({ Button: ({ children, ...p }: ComponentProps<'button'>) => <button {...p}>{children}</button> }));
vi.mock('@/components/ui/input', () => ({ Input: (p: ComponentProps<'input'>) => <input {...p} /> }));
vi.mock('@/components/ui/textarea', () => ({ Textarea: (p: ComponentProps<'textarea'>) => <textarea {...p} /> }));
vi.mock('@/components/ui/label', () => ({ Label: ({ children }: { children: ReactNode }) => <label>{children}</label> }));
vi.mock('@/components/ui/badge', () => ({ Badge: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock('@/components/ui/switch', () => ({ Switch: ({ checked, onCheckedChange, disabled }: { checked: boolean; onCheckedChange: (v: boolean) => void; disabled?: boolean }) => <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onCheckedChange(e.target.checked)} /> }));
vi.mock('@/components/ui/select', () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Select: Box, SelectTrigger: Box, SelectContent: Box, SelectItem: Box, SelectValue: Box };
});
vi.mock('@/components/ui/dialog', () => {
  const Box = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return { Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => open ? <div role="dialog">{children}</div> : null,
    DialogContent: Box, DialogHeader: Box, DialogTitle: Box, DialogDescription: Box };
});

const category = { categoryId: 27, code: 'TEST-CAT', nameAr: 'Test category', nameEn: 'Category', descriptionAr: null, descriptionEn: null, icon: null, sortOrder: 0, isActive: true };
const item = { itemId: 9, categoryId: 27, code: 'TEST-ITEM', nameAr: 'Test reward', nameEn: 'Reward',
  descriptionAr: '', descriptionEn: '', itemType: 'DISCOUNT_AMOUNT', priceCoins: 10, value: 5,
  serviceId: null, productId: null, minTierCode: null, stockQuantity: 4, unlimitedStock: false,
  expiresAfterDays: null, imageUrl: null, badgeText: null, isFeatured: false, isActive: true, sortOrder: 0 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const items = (value: unknown[] = [item]) => response({ ok: true, items: value });
const cats = (value: unknown[] = [category]) => response({ ok: true, categories: value });
const add = () => screen.getByRole('button', { name: 'منتج جديد' }) as HTMLButtonElement;
const refresh = () => screen.getByRole('button', { name: 'تحديث المتجر' });
const save = () => within(screen.getByRole('dialog')).getByRole('button', { name: 'إضافة المنتج' }) as HTMLButtonElement;
const fill = (label: string, value: string) => fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(label), { target: { value } });
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('CUT CLUB catalog edit guards', () => {
  it('blocks all catalog actions if either source fails, and retries both without a fake empty state', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(items()).mockResolvedValueOnce(response({ ok: false }, 503))
      .mockResolvedValueOnce(items()).mockResolvedValueOnce(cats());
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByText(/تعذر التحقق من المنتجات والتصنيفات/);
    expect(add().disabled).toBe(true);
    expect(screen.queryByText('Test reward')).toBeNull();
    expect(screen.queryByText('لا توجد منتجات')).toBeNull();
    fireEvent.click(refresh());
    await screen.findByText('Test reward');
    expect(add().disabled).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('requires a real category before creating a product', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(items([])).mockResolvedValueOnce(cats([])));
    render(<Page />);
    await screen.findByText('أنشئ تصنيفًا أولًا قبل إضافة منتج.');
    expect(add().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'التصنيفات' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('requires valid fields, keeps exact category ID and prevents duplicate writes and cancellation', async () => {
    const write = deferred();
    const fetcher = vi.fn().mockResolvedValueOnce(items([])).mockResolvedValueOnce(cats())
      .mockReturnValueOnce(write.promise).mockResolvedValueOnce(items()).mockResolvedValueOnce(cats());
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByText('لا توجد منتجات');
    fireEvent.click(add());
    expect(save().disabled).toBe(true);
    fill('الكود', 'TEST-ITEM'); fill('الاسم بالعربية', 'Test reward'); fill('الاسم بالإنجليزية', 'Reward');
    fill('السعر (نقاط)', '-1');
    expect(save().disabled).toBe(true);
    fill('السعر (نقاط)', '10');
    expect(save().disabled).toBe(false);
    const button = save();
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(fetcher.mock.calls.filter(([, p]) => p?.method === 'POST')).toHaveLength(1);
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ categoryId: 27, code: 'TEST-ITEM', priceCoins: 10 });
    expect((within(screen.getByRole('dialog')).getByRole('button', { name: 'إلغاء' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { write.resolve(response({ ok: true, item })); });
    await screen.findByText('تم حفظ المنتج.');
    expect(screen.queryByRole('dialog')).toBeNull();
    await screen.findByText('Test reward');
  });

  it('keeps a confirmed save distinct from subsequent catalog refresh failure', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(items()).mockResolvedValueOnce(cats())
      .mockResolvedValueOnce(response({ ok: true, item }))
      .mockResolvedValueOnce(response({}, 503)).mockResolvedValueOnce(cats());
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByText('Test reward');
    fireEvent.click(screen.getByRole('button', { name: 'تعديل' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'حفظ التغييرات' }));
    await screen.findByText(/تعذر التحقق من المنتجات والتصنيفات/);
    expect(screen.getByText('تم حفظ المنتج.')).toBeTruthy();
    expect(add().disabled).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('requires a new catalog read before repeating an unconfirmed mutation', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(items()).mockResolvedValueOnce(cats())
      .mockResolvedValueOnce(response({ ok: true, item: { ...item, itemId: 99 } }));
    vi.stubGlobal('fetch', fetcher);
    render(<Page />);
    await screen.findByText('Test reward');
    fireEvent.click(screen.getByRole('button', { name: 'تعديل' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'حفظ التغييرات' }));
    await screen.findByText(/لم يتم تأكيد حفظ المنتج/);
    expect(screen.queryByText('تم حفظ المنتج.')).toBeNull();
    expect((within(screen.getByRole('dialog')).getByRole('button', { name: 'حفظ التغييرات' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'إلغاء' }));
    expect(add().disabled).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
