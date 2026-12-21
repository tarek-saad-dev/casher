import type { ReconciliationBasis, ReconciliationItem } from './treasuryInvoiceReconciliation';

const csvText = (text: string): string => {
  // Excel and LibreOffice must treat textual identifiers/labels as text.
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
};
const csvMoney = (amount: number | null): string =>
  amount !== null && Number.isFinite(amount) ? amount.toFixed(2) : '';

export function treasuryInvoiceReconciliationCsv(
  rows: readonly ReconciliationItem[],
  labels: Readonly<Record<ReconciliationBasis, string>>,
): string {
  const headers = ['رقم الفاتورة', 'نوع الفاتورة', 'تاريخ الفاتورة', 'المطابقة', 'صافي الفاتورة',
    'صافي الموظفين', 'التحصيل المحدد', 'تحصيل الخدمات', 'تحصيل المنتجات', 'غير مصنّف', 'تحصيل بنود أخرى'];
  return '\uFEFF' + [
    headers.map(csvText).join(','),
    ...rows.map(row => [
      Number.isSafeInteger(row.invoiceId) && row.invoiceId > 0 ? String(row.invoiceId) : '',
      csvText(row.invoiceType), csvText(row.invoiceDate ?? ''), csvText(labels[row.basis]),
      csvMoney(row.invoiceNet), csvMoney(row.employeeNet), csvMoney(row.selectedCash),
      csvMoney(row.selectedServiceCash), csvMoney(row.selectedProductCash),
      csvMoney(row.selectedUnclassifiedCash), csvMoney(row.selectedOtherInvoiceCash),
    ].join(',')),
  ].join('\r\n') + '\r\n';
}
