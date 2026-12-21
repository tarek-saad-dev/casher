'use client';

import { useState } from 'react';
import type { ExpenseTransaction } from '@/lib/types';
import { ChevronLeft, ChevronRight, AlertTriangle, Edit2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import EditExpenseCategoryDialog from './EditExpenseCategoryDialog';
import {
  formatExpenseCurrency,
  formatExpenseDate,
  formatExpenseId,
  formatExpenseNumber,
  formatExpenseTime,
} from './expenseFormat';
import { cashMoveDeleteToastMessage, notifyEmployeeLedgerRefresh } from '@/lib/cashMoveDeleteClient';
import { useOperationalToast } from '@/components/session/OperationalToast';

interface ExpenseTransactionsTableProps {
  transactions: ExpenseTransaction[];
  loading: boolean;
  onRefresh?: () => void;
}

export default function ExpenseTransactionsTable({
  transactions,
  loading,
  onRefresh,
}: ExpenseTransactionsTableProps) {
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize] = useState(25);
  const [showOnlyUncategorized, setShowOnlyUncategorized] = useState(false);
  const [editingExpense, setEditingExpense] = useState<{ id: number; category: string } | null>(null);
  const [deletingExpense, setDeletingExpense] = useState<{ id: number; invID: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { showToast } = useOperationalToast();

  const formatCurrency = formatExpenseCurrency;

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <h3 className="text-lg font-semibold mb-4">تفاصيل المعاملات</h3>
        <div className="space-y-2">
          {[...Array(10)].map((_, i) => (
            <div key={i} className="h-12 bg-muted rounded animate-pulse"></div>
          ))}
        </div>
      </div>
    );
  }

  // Filter transactions based on uncategorized flag
  const filteredTransactions = showOnlyUncategorized
    ? transactions.filter((t) => t.needsCategorization)
    : transactions;

  const uncategorizedCount = transactions.filter((t) => t.needsCategorization).length;

  if (filteredTransactions.length === 0) {
    return (
      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">تفاصيل المعاملات</h3>
          {uncategorizedCount > 0 && (
            <Button
              variant={showOnlyUncategorized ? 'default' : 'outline'}
              size="sm"
              onClick={() => setShowOnlyUncategorized(!showOnlyUncategorized)}
              className="min-h-11 gap-2 sm:min-h-8"
            >
              <AlertTriangle className="h-4 w-4" />
              غير مصنفة ({formatExpenseNumber(uncategorizedCount)})
            </Button>
          )}
        </div>
        <div className="text-center py-12 text-muted-foreground">
          <p className="text-lg">
            {showOnlyUncategorized ? 'لا توجد معاملات غير مصنفة' : 'لا توجد معاملات في هذا الشهر'}
          </p>
          <p className="text-sm mt-2">
            {showOnlyUncategorized ? 'جميع المعاملات مصنفة بشكل صحيح' : 'جرب اختيار شهر آخر'}
          </p>
        </div>
      </div>
    );
  }

  // Pagination
  const totalPages = Math.ceil(filteredTransactions.length / pageSize);
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = startIndex + pageSize;
  const currentTransactions = filteredTransactions.slice(startIndex, endIndex);

  const goToPage = (page: number) => {
    setCurrentPage(Math.max(1, Math.min(page, totalPages)));
  };

  const handleEditSuccess = () => {
    setEditingExpense(null);
    if (onRefresh) {
      onRefresh();
    }
  };

  const handleDelete = async () => {
    if (!deletingExpense) return;

    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/expenses/${deletingExpense.id}/category`, {
        method: 'DELETE',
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
      if (onRefresh) {
        onRefresh();
      }
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'حدث خطأ غير متوقع');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      {editingExpense && (
        <EditExpenseCategoryDialog
          expenseId={editingExpense.id}
          currentCategory={editingExpense.category}
          onClose={() => setEditingExpense(null)}
          onSuccess={handleEditSuccess}
        />
      )}

      {deletingExpense && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-card border border-border rounded-lg shadow-lg max-w-sm w-full max-h-[85dvh] overflow-y-auto p-4 sm:p-6">
            <h3 className="text-lg font-semibold mb-3">تأكيد الحذف</h3>
            <p className="text-sm text-muted-foreground mb-4">
              هل أنت متأكد من حذف المصروف رقم <span className="font-bold">#{formatExpenseNumber(deletingExpense.invID)}</span>؟
              <br />
              <span className="text-destructive">لا يمكن التراجع عن هذا الإجراء.</span>
            </p>
            {deleteError && (
              <p role="alert" className="mb-4 rounded-lg border border-destructive/40 bg-destructive-soft px-3 py-2 text-sm text-destructive">{deleteError}</p>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setDeletingExpense(null)}
                disabled={deleting}
              >
                إلغاء
              </Button>
              <Button
                variant="destructive"
                onClick={handleDelete}
                disabled={deleting}
                className="gap-2"
              >
                {deleting ? (
                  <>جاري الحذف...</>
                ) : (
                  <>
                    <Trash2 className="h-4 w-4" />
                    حذف
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="bg-card border border-border rounded-lg p-3 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h3 className="text-lg font-semibold">تفاصيل المعاملات</h3>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {uncategorizedCount > 0 && (
            <Button
              variant={showOnlyUncategorized ? 'default' : 'outline'}
              size="sm"
              onClick={() => {
                setShowOnlyUncategorized(!showOnlyUncategorized);
                setCurrentPage(1); // Reset to first page when filtering
              }}
              className="min-h-11 gap-2 sm:min-h-8"
            >
              <AlertTriangle className="h-4 w-4" />
              {showOnlyUncategorized ? 'عرض الكل' : `غير مصنفة (${formatExpenseNumber(uncategorizedCount)})`}
            </Button>
          )}
          <div className="text-sm text-muted-foreground whitespace-nowrap">
            {showOnlyUncategorized 
              ? `${formatExpenseNumber(filteredTransactions.length)} معاملة غير مصنفة`
              : `إجمالي: ${formatExpenseNumber(transactions.length)} معاملة`
            }
          </div>
        </div>
      </div>

      {/* Mobile cards */}
      <ul className="divide-y divide-border md:hidden">
        {currentTransactions.map((transaction) => (
          <li
            key={transaction.ID}
            className={`py-3 ${transaction.needsCategorization ? 'bg-warning-soft -mx-3 px-3' : ''}`}
          >
            <div className="flex items-start justify-between gap-3">
              <span
                className={`inline-flex min-w-0 items-center rounded-md px-2 py-1 text-xs font-medium ${
                  transaction.needsCategorization
                    ? 'bg-warning-soft text-warning border border-warning/50'
                    : 'bg-info-soft text-info'
                }`}
              >
                <span className="break-words">{transaction.CatName}</span>
              </span>
              <span className="shrink-0 text-base font-bold text-destructive whitespace-nowrap" dir="ltr">
                {formatCurrency(transaction.GrandTolal)}
              </span>
            </div>
            {transaction.needsCategorization && (
              <div className="mt-1 text-xs font-medium text-warning">⚠️ يحتاج تصنيف</div>
            )}
            <div className="mt-1.5 text-sm text-muted-foreground whitespace-nowrap text-right" dir="ltr">
              {formatExpenseDate(transaction.invDate)} · {formatExpenseTime(transaction.invTime, transaction.invDate)}
            </div>
            <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span>{transaction.PaymentMethod || '—'}</span>
              <span>{transaction.UserName || '—'}</span>
              <span dir="ltr">{formatExpenseId(transaction.invID)}</span>
            </div>
            {transaction.Notes && (
              <div className="mt-1 text-xs text-muted-foreground break-words">{transaction.Notes}</div>
            )}
            {transaction.needsCategorization && (
              <div className="mt-1 flex items-center justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingExpense({ id: transaction.ID, category: transaction.CatName })}
                  className="min-h-11 gap-2 px-4 text-xs"
                >
                  <Edit2 className="h-4 w-4" />
                  تعديل
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => { setDeleteError(null); setDeletingExpense({ id: transaction.ID, invID: transaction.invID }); }}
                  className="min-h-11 gap-2 px-3 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="h-4 w-4" />
                  مسح
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <div className="hidden overflow-x-auto md:block">
        <table className="w-full">
          <thead>
            <tr className="border-b border-border">
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">#</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">التاريخ</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">الوقت</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">الفئة</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">المبلغ</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">طريقة الدفع</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">المستخدم</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">الملاحظات</th>
              <th className="text-right py-3 px-2 text-sm font-medium text-muted-foreground whitespace-nowrap">إجراءات</th>
            </tr>
          </thead>
          <tbody>
            {currentTransactions.map((transaction) => (
              <tr
                key={transaction.ID}
                className={`border-b border-border hover:bg-muted/50 transition-colors ${
                  transaction.needsCategorization ? 'bg-warning-soft' : ''
                }`}
              >
                <td className="py-3 px-2 text-sm whitespace-nowrap text-muted-foreground whitespace-nowrap text-right" dir="ltr">
                  {formatExpenseId(transaction.invID)}
                </td>
                <td className="py-3 px-2 text-sm whitespace-nowrap text-right" dir="ltr">
                  {formatExpenseDate(transaction.invDate)}
                </td>
                <td className="py-3 px-2 text-sm whitespace-nowrap text-muted-foreground whitespace-nowrap text-right" dir="ltr">
                  {formatExpenseTime(transaction.invTime, transaction.invDate)}
                </td>
                <td className="py-3 px-2 text-sm whitespace-nowrap">
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex items-center px-2 py-1 rounded-md text-xs font-medium ${
                      transaction.needsCategorization 
                        ? 'bg-warning-soft text-warning border border-warning/50' 
                        : 'bg-info-soft text-info'
                    }`}>
                      {transaction.CatName}
                    </span>
                    {transaction.needsCategorization && (
                      <span className="text-xs text-warning font-medium">⚠️ يحتاج تصنيف</span>
                    )}
                  </div>
                </td>
                <td className="py-3 px-2 text-sm whitespace-nowrap font-bold text-destructive">
                  {formatCurrency(transaction.GrandTolal)}
                </td>
                <td className="py-3 px-2 text-sm whitespace-nowrap text-muted-foreground">
                  {transaction.PaymentMethod || '—'}
                </td>
                <td className="py-3 px-2 text-sm whitespace-nowrap text-muted-foreground">
                  {transaction.UserName || '—'}
                </td>
                <td className="py-3 px-2 text-sm whitespace-nowrap text-muted-foreground max-w-xs truncate">
                  {transaction.Notes || '—'}
                </td>
                <td className="py-3 px-2 whitespace-nowrap">
                  {transaction.needsCategorization && (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setEditingExpense({ id: transaction.ID, category: transaction.CatName })}
                        className="gap-2 text-xs"
                      >
                        <Edit2 className="h-3 w-3" />
                        تعديل
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => { setDeleteError(null); setDeletingExpense({ id: transaction.ID, invID: transaction.invID }); }}
                        className="gap-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                      >
                        <Trash2 className="h-3 w-3" />
                        مسح
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 mt-4 pt-4 border-t border-border">
          <div className="text-sm text-muted-foreground">
            صفحة {formatExpenseNumber(currentPage)} من {formatExpenseNumber(totalPages)}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => goToPage(currentPage - 1)}
              disabled={currentPage === 1}
              className="min-h-11 px-4 sm:min-h-8"
            >
              <ChevronRight className="h-4 w-4" />
              السابق
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => goToPage(currentPage + 1)}
              disabled={currentPage === totalPages}
              className="min-h-11 px-4 sm:min-h-8"
            >
              التالي
              <ChevronLeft className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
      </div>
    </>
  );
}
