'use client';

import { useState } from 'react';
import { Trash2, ShoppingCart, Pencil, Check, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { CartItem, Barber } from '@/lib/types';
import { computeServiceLineTotals } from '@/lib/sales/service-line-totals';
import { groupCartForDisplay } from '@/lib/pos/groomPackageCart';

interface CartPanelProps {
  items: CartItem[];
  barbers: Barber[];
  onRemove: (id: string) => void;
  onRemoveMany?: (ids: string[]) => void;
  onUpdateItem: (id: string, patch: Partial<CartItem>) => void;
}

export default function CartPanel({
  items,
  barbers,
  onRemove,
  onRemoveMany,
  onUpdateItem,
}: CartPanelProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pickedBarber, setPickedBarber] = useState<Barber | null>(null);
  const [discountMode, setDiscountMode] = useState<'value' | 'percent'>('value');
  const [discountDraft, setDiscountDraft] = useState('');

  const displayRows = groupCartForDisplay(items);

  function openEdit(item: CartItem) {
    setEditingId(item.id);
    setPickedBarber(barbers.find((b) => b.EmpID === item.EmpID) ?? null);
    setDiscountMode(item.Dis > 0 && item.DisVal === 0 ? 'percent' : 'value');
    setDiscountDraft(
      item.DisVal > 0 ? String(item.DisVal) : item.Dis > 0 ? String(item.Dis) : '',
    );
  }

  function applyLineDiscount(item: CartItem) {
    const raw = parseFloat(discountDraft) || 0;
    const totals = computeServiceLineTotals({
      sPrice: item.SPrice,
      qty: item.Qty,
      discountPercent: discountMode === 'percent' ? raw : undefined,
      discountValue: discountMode === 'value' ? raw : undefined,
    });
    onUpdateItem(item.id, {
      Dis: totals.discountPercent,
      DisVal: totals.discountValue,
      SPriceAfterDis: totals.netAmount,
    });
  }

  function confirmEdit(item: CartItem) {
    applyLineDiscount(item);
    if (pickedBarber) {
      const patch = { EmpID: pickedBarber.EmpID, EmpName: pickedBarber.EmpName };
      onUpdateItem(item.id, patch);
      // Propagate barber to the whole package group when editing the package unit
      if (item.packageMeta?.groupKey) {
        const groupKey = item.packageMeta.groupKey;
        items
          .filter((i) => i.packageMeta?.groupKey === groupKey && i.id !== item.id)
          .forEach((i) => onUpdateItem(i.id, patch));
      }
    }
    setEditingId(null);
    setPickedBarber(null);
    setDiscountDraft('');
  }

  function cancelEdit() {
    setEditingId(null);
    setPickedBarber(null);
    setDiscountDraft('');
  }

  function removePackageGroup(ids: string[]) {
    if (onRemoveMany) onRemoveMany(ids);
    else ids.forEach((id) => onRemove(id));
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <ShoppingCart className="w-10 h-10 mb-3 opacity-30" />
        <p className="text-sm">لا توجد خدمات مضافة</p>
        <p className="text-xs mt-1">اختر حلاق ثم اضغط على خدمة لإضافتها</p>
      </div>
    );
  }

  let visualIndex = 0;

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold text-muted-foreground">
          الخدمات المختارة ({displayRows.length})
        </h3>
      </div>
      <div className="min-w-0 md:max-h-[320px] md:overflow-y-auto md:overscroll-contain md:pe-1">
        <div className="space-y-1.5">
          {displayRows.map((row) => {
            if (row.kind === 'package') {
              visualIndex += 1;
              const idx = visualIndex;
              const isEditing = editingId === row.anchor.id;
              const draftRaw = isEditing ? parseFloat(discountDraft) || 0 : null;
              const line = computeServiceLineTotals({
                sPrice: row.anchor.SPrice,
                qty: row.anchor.Qty,
                discountPercent:
                  isEditing && discountMode === 'percent' ? draftRaw! : row.anchor.Dis,
                discountValue:
                  isEditing && discountMode === 'value'
                    ? draftRaw!
                    : isEditing
                      ? undefined
                      : row.anchor.DisVal,
              });
              const addonTotal = row.addons.reduce(
                (sum, a) =>
                  sum +
                  computeServiceLineTotals({
                    sPrice: a.SPrice,
                    qty: a.Qty,
                    discountPercent: a.Dis,
                    discountValue: a.DisVal,
                  }).netAmount,
                0,
              );

              return (
                <div key={row.groupKey} className="space-y-1.5">
                  <div className="rounded-lg border border-primary/30 bg-card overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <span className="flex items-center justify-center w-6 h-6 rounded-full bg-primary/15 text-xs font-bold shrink-0 text-primary">
                          {idx}
                        </span>
                        <div className="min-w-0">
                          <p className="break-words text-sm font-medium text-foreground">
                            {row.packageNameAr || row.packageName}
                          </p>
                          <p className="break-words text-xs text-muted-foreground">
                            {row.includedCount} خدمات مشمولة · {row.anchor.EmpName}
                          </p>
                        </div>
                      </div>
                      <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
                        <span className="me-1 whitespace-nowrap text-sm font-bold tabular-nums text-foreground">
                          {line.netAmount.toFixed(2)} ج.م
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-11 shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() =>
                            editingId === row.anchor.id ? cancelEdit() : openEdit(row.anchor)
                          }
                          type="button"
                          aria-label="تعديل الحلاق أو الخصم"
                          title="تعديل الحلاق / الخصم"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-11 shrink-0 text-destructive hover:bg-destructive-soft hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                          onClick={() => removePackageGroup(row.allIds)}
                          type="button"
                          aria-label="حذف الباقة"
                          title="حذف الباقة"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>

                    {isEditing && (
                      <div className="border-t border-border bg-muted/30 p-2.5 space-y-2">
                        <p className="text-xs text-muted-foreground font-medium">اختر الحلاق:</p>
                        <div className="flex flex-wrap gap-1.5">
                          {barbers.map((b) => (
                            <button
                              key={b.EmpID}
                              type="button"
                              aria-pressed={pickedBarber?.EmpID === b.EmpID}
                              onClick={() => setPickedBarber(b)}
                              className={`min-h-11 rounded-md border px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                pickedBarber?.EmpID === b.EmpID
                                  ? 'bg-primary text-primary-foreground border-primary'
                                  : 'border-border bg-card hover:bg-muted'
                              }`}
                            >
                              {b.EmpName}
                            </button>
                          ))}
                        </div>
                        <p className="text-xs text-muted-foreground font-medium pt-1">خصم الباقة:</p>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            aria-pressed={discountMode === 'value'}
                            onClick={() => setDiscountMode('value')}
                            className={`min-h-11 rounded-md border px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              discountMode === 'value'
                                ? 'bg-primary text-primary-foreground border-primary'
                                : 'border-border'
                            }`}
                          >
                            قيمة
                          </button>
                          <button
                            type="button"
                            aria-pressed={discountMode === 'percent'}
                            onClick={() => setDiscountMode('percent')}
                            className={`min-h-11 rounded-md border px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                              discountMode === 'percent'
                                ? 'bg-primary text-primary-foreground border-primary'
                                : 'border-border'
                            }`}
                          >
                            نسبة %
                          </button>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            value={discountDraft}
                            onChange={(e) => setDiscountDraft(e.target.value)}
                            aria-label={discountMode === 'percent' ? 'نسبة الخصم' : 'قيمة الخصم بالجنيه'}
                            className="min-h-11 w-24 text-center text-sm tabular-nums"
                            dir="ltr"
                            placeholder={discountMode === 'percent' ? '%' : 'ج.م'}
                          />
                        </div>
                        <div className="flex gap-2 justify-end pt-1">
                          <Button variant="ghost" size="sm" type="button" className="min-h-11 gap-1 text-xs" onClick={cancelEdit}>
                            <X className="w-3 h-3" /> إلغاء
                          </Button>
                          <Button
                            size="sm"
                            type="button" className="min-h-11 gap-1 text-xs"
                            onClick={() => confirmEdit(row.anchor)}
                            disabled={!pickedBarber}
                          >
                            <Check className="w-3 h-3" /> تأكيد
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>

                  {row.addons.map((addon) => {
                    visualIndex += 1;
                    const aLine = computeServiceLineTotals({
                      sPrice: addon.SPrice,
                      qty: addon.Qty,
                      discountPercent: addon.Dis,
                      discountValue: addon.DisVal,
                    });
                    return (
                      <div
                        key={addon.id}
                        className="ms-2 overflow-hidden rounded-lg border border-border bg-card/80"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                          <div className="flex min-w-0 flex-1 items-start gap-2">
                            <span className="flex items-center justify-center w-6 h-6 rounded-full bg-muted text-xs font-bold shrink-0">
                              {visualIndex}
                            </span>
                            <div className="min-w-0">
                              <p className="break-words text-sm font-medium text-foreground">{addon.ProName}</p>
                              <p className="break-words text-xs text-muted-foreground">{addon.EmpName}</p>
                            </div>
                          </div>
                          <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
                            <span className="me-1 whitespace-nowrap text-sm font-bold tabular-nums text-foreground">
                              {aLine.netAmount.toFixed(2)} ج.م
                            </span>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-11 shrink-0 text-destructive hover:bg-destructive-soft hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                              onClick={() => onRemove(addon.id)}
                              type="button"
                              aria-label="حذف الإضافة"
                              title="حذف الإضافة"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {addonTotal > 0 && (
                    <p className="ms-2 rounded-md bg-muted px-2 py-1.5 text-xs font-medium text-foreground">
                      إجمالي الباقة والإضافات: {(line.netAmount + addonTotal).toFixed(2)} ج.م
                    </p>
                  )}
                </div>
              );
            }

            const item = row.item;
            visualIndex += 1;
            const idx = visualIndex;
            const isEditing = editingId === item.id;
            const draftRaw = isEditing ? parseFloat(discountDraft) || 0 : null;
            const line = computeServiceLineTotals({
              sPrice: item.SPrice,
              qty: item.Qty,
              discountPercent:
                isEditing && discountMode === 'percent' ? draftRaw! : item.Dis,
              discountValue:
                isEditing && discountMode === 'value'
                  ? draftRaw!
                  : isEditing
                    ? undefined
                    : item.DisVal,
            });
            return (
              <div key={item.id} className="rounded-lg border border-border bg-card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 p-2.5">
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <span className="flex items-center justify-center w-6 h-6 rounded-full bg-muted text-xs font-bold shrink-0">
                      {idx}
                    </span>
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-foreground">{item.ProName}</p>
                      <p className="break-words text-xs text-muted-foreground">{item.EmpName}</p>
                      <p className="text-[11px] text-muted-foreground mt-0.5" dir="ltr">
                        {line.grossAmount.toFixed(2)}
                        {line.discountValue > 0
                          ? ` − ${line.discountValue.toFixed(2)} = ${line.netAmount.toFixed(2)}`
                          : ''}{' '}
                        ج.م
                      </p>
                    </div>
                  </div>
                  <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
                    <span className="me-1 whitespace-nowrap text-sm font-bold tabular-nums text-foreground">
                      {line.netAmount.toFixed(2)} ج.م
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-11 shrink-0 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => (editingId === item.id ? cancelEdit() : openEdit(item))}
                      type="button"
                          aria-label="تعديل الحلاق أو الخصم"
                          title="تعديل الحلاق / الخصم"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-11 shrink-0 text-destructive hover:bg-destructive-soft hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onRemove(item.id)}
                      type="button"
                      aria-label="حذف الخدمة"
                      title="حذف"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>

                {editingId === item.id && (
                  <div className="border-t border-border bg-muted/30 p-2.5 space-y-2">
                    <p className="text-xs text-muted-foreground font-medium">اختر الحلاق:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {barbers.map((b) => (
                        <button
                          key={b.EmpID}
                          type="button"
                              aria-pressed={pickedBarber?.EmpID === b.EmpID}
                              onClick={() => setPickedBarber(b)}
                          className={`min-h-11 rounded-md border px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            pickedBarber?.EmpID === b.EmpID
                              ? 'bg-primary text-primary-foreground border-primary'
                              : 'border-border bg-card hover:bg-muted'
                          }`}
                        >
                          {b.EmpName}
                        </button>
                      ))}
                    </div>

                    <p className="text-xs text-muted-foreground font-medium pt-1">خصم الخدمة:</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        aria-pressed={discountMode === 'value'}
                            onClick={() => setDiscountMode('value')}
                        className={`min-h-11 rounded-md border px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          discountMode === 'value'
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'border-border'
                        }`}
                      >
                        قيمة
                      </button>
                      <button
                        type="button"
                        aria-pressed={discountMode === 'percent'}
                            onClick={() => setDiscountMode('percent')}
                        className={`min-h-11 rounded-md border px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          discountMode === 'percent'
                            ? 'bg-primary text-primary-foreground border-primary'
                            : 'border-border'
                        }`}
                      >
                        نسبة %
                      </button>
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        value={discountDraft}
                        onChange={(e) => setDiscountDraft(e.target.value)}
                        aria-label={discountMode === 'percent' ? 'نسبة الخصم' : 'قيمة الخصم بالجنيه'}
                            className="min-h-11 w-24 text-center text-sm tabular-nums"
                        dir="ltr"
                        placeholder={discountMode === 'percent' ? '%' : 'ج.م'}
                      />
                    </div>
                    <div className="text-[11px] text-muted-foreground space-y-0.5">
                      <div>السعر: {line.grossAmount.toFixed(2)} ج.م</div>
                      <div>الخصم: {line.discountValue.toFixed(2)} ج.م</div>
                      <div className="font-medium text-foreground">
                        الصافي: {line.netAmount.toFixed(2)} ج.م
                      </div>
                    </div>

                    <div className="flex gap-2 justify-end pt-1">
                      <Button variant="ghost" size="sm" type="button" className="min-h-11 gap-1 text-xs" onClick={cancelEdit}>
                        <X className="w-3 h-3" /> إلغاء
                      </Button>
                      <Button
                        size="sm"
                        type="button" className="min-h-11 gap-1 text-xs"
                        onClick={() => confirmEdit(item)}
                        disabled={!pickedBarber}
                      >
                        <Check className="w-3 h-3" /> تأكيد
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
