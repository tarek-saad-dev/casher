// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode, ComponentProps } from 'react';
import Page from '../page';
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


vi.mock('next/link', () => ({ default: ({ href, children, ...props }: ComponentProps<'a'>) => <a href={href} {...props}>{children}</a> }));
const category = { categoryId: 27, code: 'TEST-CAT', nameAr: 'Test category', nameEn: 'Category', descriptionAr: null, descriptionEn: null, icon: null, sortOrder: 0, isActive: true };
const item = { itemId: 9, categoryId: 27, code: 'TEST-ITEM', nameAr: 'Test reward', nameEn: 'Reward',
  descriptionAr: '', descriptionEn: '', itemType: 'DISCOUNT_AMOUNT', priceCoins: 10, value: 5,
  serviceId: null, productId: null, minTierCode: null, stockQuantity: 4, unlimitedStock: false,
  expiresAfterDays: null, imageUrl: null, badgeText: null, isFeatured: false, isActive: true, sortOrder: 0 };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const items = (value: unknown[] = [item]) => response({ ok: true, items: value });
const cats = (value: unknown[] = [category]) => response({ ok: true, categories: value });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe('Mystery box navigation in generic store', () => {
  it('keeps boxes visible but routes their management away from generic writes', async () => {
    const box={...item,itemId:10,code:'BOX',nameAr:'Test box',nameEn:'Box',itemType:'MYSTERY_BOX'};
    const fetcher=vi.fn().mockImplementation((url:string) => Promise.resolve(url.includes('/categories') ? cats() : items([item,box])));
    vi.stubGlobal('fetch',fetcher);
    render(<Page />);
    await screen.findByText('Test box');
    expect(screen.getByRole('link',{name:'إدارة الصندوق'}).getAttribute('href')).toBe('/admin/cut-club/mystery-boxes');
    expect(screen.getByRole('link',{name:'إدارة صناديق الغموض'}).getAttribute('href')).toBe('/admin/cut-club/mystery-boxes');
    expect(screen.getAllByRole('button',{name:'تعديل'})).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'منتج جديد'}));
    const dialog=screen.getByRole('dialog');
    expect(within(dialog).queryByText('صندوق غموض')).toBeNull();
    expect(within(dialog).getByText('إضافة المنتج')).toBeTruthy();
    expect(fetcher.mock.calls.every((args:unknown[])=>args.length===1 || (args[1] as RequestInit | undefined)?.method===undefined)).toBe(true);
  });
});
