'use client';

import { useState } from 'react';
import { ChevronLeft, ChevronDown, Edit2, Trash2, AlertTriangle, FileDown, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import EditExpenseCategoryDialog from './EditExpenseCategoryDialog';
import type { ExpenseTransaction } from '@/lib/types';
import { exportCategoryToPdf } from '@/lib/exportCategoryPdf';
import {
  formatExpenseCurrency,
  formatExpenseDate,
  formatExpenseId,
  formatExpenseNumber,
  formatExpenseTime,
} from './expenseFormat';
import { cashMoveDeleteToastMessage, notifyEmployeeLedgerRefresh } from '@/lib/cashMoveDeleteClient';
import { useOperationalToast } from '@/components/session/OperationalToast';

interface CategoryExpenses {
  CatName: string;
  ExpINID: number;
  TotalAmount: number;
  Count: number;
  transactions: ExpenseTransaction[];
}

interface ExpenseByCategoryViewProps {
  transactions: ExpenseTransaction[];
  loading: boolean;
  onRefresh?: () => void;
}

export default function ExpenseByCategoryView({
  transactions,
  loading,
  onRefresh,
}: ExpenseByCategoryViewProps) {
  const [expandedCategory, setExpandedCategory] = useState<number | null>(null);
  const { showToast } = useOperationalToast();
  const [editingExpense, setEditingExpense] = useState<{ id: number; category: string } | null>(null);
  const [deletingExpense, setDeletingExpense] = useState<{ id: number; invID: number } | null>(null);
  const [deletingCategory, setDeletingCategory] = useState<{ ExpINID: number; CatName: string; Count: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [exportingCategory, setExportingCategory] = useState<number | null>(null);

  const formatCurrency = formatExpenseCurrency;

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">المصروفات حسب الفئة</h3>
        <div className="space-y-2">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-16 bg-muted rounded animate-pulse"></div>
          ))}
        </div>
      </div>
    );
  }

  // Group transactions by category
  const categoryMap = new Map<number, CategoryExpenses>();
  
  transactions.forEach((transaction) => {
    const catId = transaction.ExpINID;
    if (!categoryMap.has(catId)) {
      categoryMap.set(catId, {
        CatName: transaction.CatName,
        ExpINID: catId,
        TotalAmount: 0,
        Count: 0,
        transactions: [],
      });
    }
    const cat = categoryMap.get(catId)!;
    cat.TotalAmount += transaction.GrandTolal;
    cat.Count += 1;
    cat.transactions.push(transaction);
  });

  // Convert to array and sort by total amount descending
  const categories = Array.from(categoryMap.values()).sort(
    (a, b) => b.TotalAmount - a.TotalAmount
  );

  if (categories.length === 0) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">المصروفات حسب الفئة</h3>
        <div className="text-center py-12 text-muted-foreground">
          <p className="text-lg">لا توجد مصروفات في هذا الشهر</p>
        </div>
      </div>
    );
  }

  const toggleCategory = (catId: number) => {
    setExpandedCategory(expandedCategory === catId ? null : catId);
  };

  const handleEditSuccess = () => {
    setEditingExpense(null);
    if (onRefresh) {
      onRefresh();
    }
  };

  const openDeleteExpense = (id: number, invID: number) => {
    setDeleteReason('');
    setDeleteError(null);
    setDeletingExpense({ id, invID });
  };

  const openDeleteCategory = (ExpINID: number, CatName: string, Count: number) => {
    setDeleteReason('');
    setDeleteError(null);
    setDeletingCategory({ ExpINID, CatName, Count });
  };

  const handleDeleteExpense = async () => {
    if (!deletingExpense) return;

    const normalizedReason = deleteReason.trim();
    if (!normalizedReason) {
      setDeleteError('يجب إدخال سبب الحذف');
      return;
    }

    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/expenses/${deletingExpense.id}/category`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: normalizedReason }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || 'فشل حذف المصروف');
      }

      if (typeof data.ledgerDeletedCount === 'number' && data.ledgerDeletedCount > 0) {
        notifyEmployeeLedgerRefresh();
        showToast(cashMoveDeleteToastMessage(data, 'تم حذف الحركة وحذف تأثيرها من دفتر الموظفين.'));
      }

      setDeletingExpense(null);
      setDeleteReason('');
      if (onRefresh) onRefresh();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      setDeleting(false);
    }
  };

  const handleDeleteCategoryExpenses = async () => {
    if (!deletingCategory) return;

    const normalizedReason = deleteReason.trim();
    if (!normalizedReason) {
      setDeleteError('يجب إدخال سبب الحذف');
      return;
    }

    setDeleting(true);
    setDeleteError(null);
    try {
      const categoryTransactions = transactions.filter(t => t.ExpINID === deletingCategory.ExpINID);
      let anyLedgerDeleted = false;

      for (const transaction of categoryTransactions) {
        const response = await fetch(`/api/expenses/${transaction.ID}/category`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: normalizedReason }),
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || 'فشل حذف المصروفات');
        }
        if (typeof data.ledgerDeletedCount === 'number' && data.ledgerDeletedCount > 0) {
          anyLedgerDeleted = true;
        }
      }

      if (anyLedgerDeleted) {
        notifyEmployeeLedgerRefresh();
        showToast('تم حذف الحركة وحذف تأثيرها من دفتر الموظفين.');
      }

      setDeletingCategory(null);
      setDeleteReason('');
      if (onRefresh) onRefresh();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      {/* Edit Expense Dialog */}
      {editingExpense && (
        <EditExpenseCategoryDialog
          expenseId={editingExpense.id}
          currentCategory={editingExpense.category}
          onClose={() => setEditingExpense(null)}
          onSuccess={handleEditSuccess}
        />
      )}

      {/* Delete Single Expense Confirmation */}
      {deletingExpense && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-card border border-border rounded-lg shadow-lg max-w-sm w-full max-h-[85dvh] overflow-y-auto p-4 sm:p-6">
            <h3 className="text-lg font-semibold mb-3">تأكيد الحذف</h3>
            <p className="text-sm text-muted-foreground mb-4">
              هل أنت متأكد من حذف المصروف رقم <span className="font-bold">#{formatExpenseNumber(deletingExpense.invID)}</span>؟
              <br />
              <span className="text-destructive">لا يمكن التراجع عن هذا الإجراء.</span>
            </p>
            <div className="mb-4">
              <label className="block text-sm font-medium mb-1">
                سبب الحذف <span className="text-destructive">*</span>
              </label>
              <textarea
                className="w-full border border-border rounded-md px-3 py-2 text-sm bg-background resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                rows={3}
                placeholder="أدخل سبب حذف هذا المصروف..."
                value={deleteReason}
                onChange={(e) => {
                  setDeleteReason(e.target.value);
                  if (deleteError) setDeleteError(null);
                }}
                disabled={deleting}
              />
              {deleteError && (
                <p className="text-xs text-destructive mt-1">{deleteError}</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => { setDeletingExpense(null); setDeleteReason(''); setDeleteError(null); }}
                disabled={deleting}
              >
                إلغاء
              </Button>
              <Button
                variant="destructive"
                onClick={handleDeleteExpense}
                disabled={deleting || !deleteReason.trim()}
                className="min-h-11 gap-2"
              >
                {deleting ? (
                  <><Loader2 className="h-4 w-4 animate-spin" />جاري الحذف...</>
                ) : (
                  <><Trash2 className="h-4 w-4" />حذف</>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Delete All Category Expenses Confirmation */}
      {deletingCategory && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-card border border-border rounded-lg shadow-lg max-w-md w-full max-h-[85dvh] overflow-y-auto p-4 sm:p-6">
            <div className="flex items-center gap-3 mb-3">
              <AlertTriangle className="h-6 w-6 text-destructive" />
              <h3 className="text-lg font-semibold">تحذير: حذف جماعي</h3>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              هل أنت متأكد من حذف <span className="font-bold text-destructive">{formatExpenseNumber(deletingCategory.Count)}</span> مصروف من فئة{' '}
              <span className="font-bold">&quot;{deletingCategory.CatName}&quot;</span>؟
              <br />
              <br />
              <span className="text-destructive font-semibold">⚠️ سيتم حذف جميع المصروفات تحت هذه الفئة في هذا الشهر!</span>
              <br />
              <span className="text-destructive">لا يمكن التراجع عن هذا الإجراء.</span>
            </p>
            <div className="mb-4">
              <label className="block text-sm font-medium mb-1">
                سبب الحذف <span className="text-destructive">*</span>
              </label>
              <textarea
                className="w-full border border-border rounded-md px-3 py-2 text-sm bg-background resize-none focus:outline-none focus:ring-2 focus:ring-ring"
                rows={3}
                placeholder="أدخل سبب حذف هذه المصروفات..."
                value={deleteReason}
                onChange={(e) => {
                  setDeleteReason(e.target.value);
                  if (deleteError) setDeleteError(null);
                }}
                disabled={deleting}
              />
              {deleteError && (
                <p className="text-xs text-destructive mt-1">{deleteError}</p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => { setDeletingCategory(null); setDeleteReason(''); setDeleteError(null); }}
                disabled={deleting}
              >
                إلغاء
              </Button>
              <Button
                variant="destructive"
                onClick={handleDeleteCategoryExpenses}
                disabled={deleting || !deleteReason.trim()}
                className="min-h-11 gap-2"
              >
                {deleting ? (
                  <><Loader2 className="h-4 w-4 animate-spin" />جاري الحذف...</>
                ) : (
                  <><Trash2 className="h-4 w-4" />حذف الكل ({formatExpenseNumber(deletingCategory.Count)})</>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">المصروفات حسب الفئة</h3>
      
      <div className="space-y-2">
        {categories.map((category) => {
          const isExpanded = expandedCategory === category.ExpINID;
          const hasUncategorized = category.transactions.some((t) => t.needsCategorization);

          return (
            <div key={category.ExpINID} className="border border-border rounded-lg overflow-hidden">
              {/* Category Header */}
              <div className={`p-3 sm:p-4 transition-colors ${isExpanded ? 'bg-muted' : 'bg-card'}`}>
                <button
                  onClick={() => toggleCategory(category.ExpINID)}
                  aria-expanded={isExpanded}
                  className="flex w-full min-h-11 items-start gap-2 text-right hover:opacity-80 transition-opacity"
                >
                  {isExpanded ? (
                    <ChevronDown className="mt-1 h-5 w-5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronLeft className="mt-1 h-5 w-5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium break-words">{category.CatName}</span>
                      {hasUncategorized && (
                        <span className="text-xs bg-warning-soft text-warning px-2 py-0.5 rounded-full border border-warning/50 whitespace-nowrap">
                          ⚠️ يحتاج مراجعة
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-sm text-muted-foreground whitespace-nowrap">
                      {formatExpenseNumber(category.Count)} {category.Count === 1 ? 'معاملة' : 'معاملات'}
                    </span>
                  </span>
                  <span className="shrink-0 text-lg font-bold text-destructive whitespace-nowrap" dir="ltr">
                    {formatCurrency(category.TotalAmount)}
                  </span>
                </button>

                <div className="mt-2 flex items-center gap-2 border-t border-border/60 pt-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={exportingCategory === category.ExpINID}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setExportingCategory(category.ExpINID);
                      try {
                        await exportCategoryToPdf({
                          categoryName: category.CatName,
                          totalAmount: category.TotalAmount,
                          count: category.Count,
                          transactions: category.transactions,
                        });
                      } catch (err) {
                        console.error('PDF export error:', err);
                      } finally {
                        setExportingCategory(null);
                      }
                    }}
                    className="min-h-11 gap-2 px-4 text-xs text-primary hover:text-primary hover:bg-primary/10 sm:min-h-8"
                  >
                    {exportingCategory === category.ExpINID ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <FileDown className="h-4 w-4" />
                    )}
                    PDF
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      openDeleteCategory(category.ExpINID, category.CatName, category.Count);
                    }}
                    className="ms-auto min-h-11 gap-2 px-3 text-xs text-destructive hover:text-destructive hover:bg-destructive/10 sm:min-h-8"
                  >
                    <Trash2 className="h-4 w-4" />
                    مسح الكل
                  </Button>
                </div>
              </div>

              {/* Expanded Transactions */}
              {isExpanded && (
                <div className="border-t border-border bg-muted/30">
                  {/* Mobile cards */}
                  <ul className="divide-y divide-border md:hidden">
                    {category.transactions.map((transaction) => (
                      <li
                        key={transaction.ID}
                        className={`p-3 ${transaction.needsCategorization ? 'bg-warning-soft' : 'bg-card'}`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm text-muted-foreground whitespace-nowrap text-right" dir="ltr">
                              {formatExpenseDate(transaction.invDate)} · {formatExpenseTime(transaction.invTime, transaction.invDate)}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                              <span>{transaction.PaymentMethod || '—'}</span>
                              <span>{transaction.UserName || '—'}</span>
                              <span dir="ltr">{formatExpenseId(transaction.invID)}</span>
                            </div>
                            {transaction.Notes && (
                              <div className="mt-1 text-xs text-muted-foreground break-words">{transaction.Notes}</div>
                            )}
                          </div>
                          <div className="shrink-0 text-base font-bold text-destructive whitespace-nowrap text-right" dir="ltr">
                            {formatCurrency(transaction.GrandTolal)}
                          </div>
                        </div>
                        <div className="mt-1 flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setEditingExpense({ id: transaction.ID, category: transaction.CatName })}
                            className="min-h-11 min-w-11 p-0 sm:min-h-8 sm:min-w-8"
                            title="تعديل"
                            aria-label="تعديل المصروف"
                          >
                            <Edit2 className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openDeleteExpense(transaction.ID, transaction.invID)}
                            className="min-h-11 min-w-11 p-0 text-destructive hover:text-destructive hover:bg-destructive/10 sm:min-h-8 sm:min-w-8"
                            title="حذف"
                            aria-label="حذف المصروف"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>

                  {/* Desktop table */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-border bg-muted/50">
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">#</th>
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">التاريخ</th>
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">الوقت</th>
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">المبلغ</th>
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">طريقة الدفع</th>
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">المستخدم</th>
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">الملاحظات</th>
                          <th className="text-right py-2 px-3 text-xs font-medium text-muted-foreground whitespace-nowrap">الإجراءات</th>
                        </tr>
                      </thead>
                      <tbody>
                        {category.transactions.map((transaction) => (
                          <tr
                            key={transaction.ID}
                            className={`border-b border-border last:border-0 ${
                              transaction.needsCategorization ? 'bg-warning-soft' : 'bg-card'
                            }`}
                          >
                            <td className="py-2 px-3 text-xs text-muted-foreground whitespace-nowrap text-right" dir="ltr">
                              {formatExpenseId(transaction.invID)}
                            </td>
                            <td className="py-2 px-3 text-xs whitespace-nowrap text-right" dir="ltr">
                              {formatExpenseDate(transaction.invDate)}
                            </td>
                            <td className="py-2 px-3 text-xs text-muted-foreground whitespace-nowrap text-right" dir="ltr">
                              {formatExpenseTime(transaction.invTime, transaction.invDate)}
                            </td>
                            <td className="py-2 px-3 text-xs font-bold text-destructive whitespace-nowrap text-right" dir="ltr">
                              {formatCurrency(transaction.GrandTolal)}
                            </td>
                            <td className="py-2 px-3 text-xs text-muted-foreground whitespace-nowrap">
                              {transaction.PaymentMethod || '—'}
                            </td>
                            <td className="py-2 px-3 text-xs text-muted-foreground whitespace-nowrap">
                              {transaction.UserName || '—'}
                            </td>
                            <td className="py-2 px-3 text-xs text-muted-foreground max-w-xs truncate">
                              {transaction.Notes || '—'}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setEditingExpense({ id: transaction.ID, category: transaction.CatName })}
                                  className="h-8 w-8 p-0"
                                  title="تعديل"
                                  aria-label="تعديل المصروف"
                                >
                                  <Edit2 className="h-4 w-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openDeleteExpense(transaction.ID, transaction.invID)}
                                  className="h-8 w-8 p-0 text-destructive hover:text-destructive hover:bg-destructive/10"
                                  title="حذف"
                                  aria-label="حذف المصروف"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      </div>
    </>
  );
}
