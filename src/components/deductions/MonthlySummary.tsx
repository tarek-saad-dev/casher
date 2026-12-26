'use client';

import { useState, useEffect, useCallback } from 'react';
import { Calendar, Users, TrendingDown, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

interface EmployeeMonthlySummary {
  EmpID: number;
  EmpName: string;
  Job: string;
  DeductionCount: number;
  TotalDeductions: number;
  FirstDeductionDate: string;
  LastDeductionDate: string;
  DeductionDetails: string;
}

interface MonthlySummaryData {
  month: string;
  monthName: string;
  employees: EmployeeMonthlySummary[];
  noncashSummary?: { TotalDeductionCount: number; GrandTotalDeductions: number; UniqueEmployeesCount: number } | null;
  summary: {
    TotalDeductionCount: number;
    GrandTotalDeductions: number;
    UniqueEmployeesCount: number;
  };
}

interface MonthlySummaryProps {
  isVisible: boolean;
  onToggle: () => void;
}

export default function MonthlySummary({ isVisible, onToggle }: MonthlySummaryProps) {
  const [data, setData] = useState<MonthlySummaryData | null>(null);
  const [loading, setLoading] = useState(false);
  const [expandedEmployees, setExpandedEmployees] = useState<Set<number>>(new Set());

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/deductions/monthly-summary');
      const result = await res.json();
      if (!res.ok) throw new Error(result.error);
      setData(result);
    } catch (err) {
      console.error('Failed to load monthly summary:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isVisible && !data) {
      loadData();
    }
  }, [isVisible, data, loadData]);

  const toggleEmployeeExpansion = (empId: number) => {
    setExpandedEmployees(prev => {
      const newSet = new Set(prev);
      if (newSet.has(empId)) {
        newSet.delete(empId);
      } else {
        newSet.add(empId);
      }
      return newSet;
    });
  };

  if (!isVisible) {
    return (
      <div className="px-3 py-2 border-b border-border bg-muted">
        <Button
          onClick={onToggle}
          variant="ghost"
          size="sm"
          className="w-full justify-between text-xs text-muted-foreground hover:text-foreground"
        >
          <span className="flex items-center gap-2">
            <Calendar className="w-3 h-3" />
            عرض ملخص الشهر
          </span>
          <ChevronDown className="w-3 h-3" />
        </Button>
      </div>
    );
  }

  return (
    <div className="px-3 py-2 border-b border-border bg-muted">
      <Button
        onClick={onToggle}
        variant="ghost"
        size="sm"
        className="w-full justify-between text-xs text-muted-foreground hover:text-foreground mb-3"
      >
        <span className="flex items-center gap-2">
          <Calendar className="w-3 h-3" />
          إخفاء ملخص الشهر
        </span>
        <ChevronUp className="w-3 h-3" />
      </Button>

      {loading && (
        <div className="flex items-center justify-center py-4 text-muted-foreground">
          <RefreshCw className="w-4 h-4 animate-spin ml-2" />
          <span className="text-xs">جاري تحميل الملخص...</span>
        </div>
      )}

      {!loading && data && (
        <div className="space-y-3">
          {data.noncashSummary && <div className="rounded-lg border border-success/40 bg-success-soft p-3">
            <p className="text-xs font-semibold">خصومات دفترية مؤكدة (بدون حركة خزنة)</p>
            <p className="text-lg font-bold">{data.noncashSummary.GrandTotalDeductions.toLocaleString('ar-EG-u-nu-latn')} ج.م</p>
            <p className="text-[10px]">{data.noncashSummary.TotalDeductionCount} خصم · {data.noncashSummary.UniqueEmployeesCount} موظف</p>
          </div>}
          {data.noncashSummary == null && <p className="text-xs text-muted-foreground">إجمالي الخصومات الدفترية غير متاح</p>}
          <p className="text-xs font-semibold text-muted-foreground">حركات خزنة قديمة — للمراجعة فقط (ليست خصومات مؤكدة)</p>
          {/* Summary Cards */}
          <div className="grid grid-cols-3 gap-2">
            <div className="bg-muted border border-border rounded-lg p-2 text-center">
              <div className="flex items-center justify-center gap-1 text-muted-foreground mb-1">
                <Users className="w-3 h-3" />
                <span className="text-[9px]">موظفين</span>
              </div>
              <p className="text-sm font-bold text-foreground">{data.summary.UniqueEmployeesCount}</p>
            </div>
            <div className="bg-muted border border-border rounded-lg p-2 text-center">
              <div className="flex items-center justify-center gap-1 text-muted-foreground mb-1">
                <TrendingDown className="w-3 h-3" />
                <span className="text-[9px]">عمليات</span>
              </div>
              <p className="text-sm font-bold text-foreground">{data.summary.TotalDeductionCount}</p>
            </div>
            <div className="bg-muted border border-border rounded-lg p-2 text-center">
              <div className="flex items-center justify-center gap-1 text-muted-foreground mb-1">
                <TrendingDown className="w-3 h-3" />
                <span className="text-[9px]">الإجمالي</span>
              </div>
              <p className="text-sm font-bold text-destructive">
                {data.summary.GrandTotalDeductions?.toLocaleString('ar-EG-u-nu-latn')} ج.م
              </p>
            </div>
          </div>

          {/* Month Header */}
          <div className="text-center">
            <h3 className="text-sm font-bold text-foreground">{data.monthName}</h3>
            <p className="text-xs text-muted-foreground">ملخص حركات خزنة قديمة</p>
          </div>

          {/* Employees List */}
          {data.employees.length === 0 ? (
            <div className="text-center py-4 text-muted-foreground">
              <p className="text-xs">لا توجد حركات خزنة قديمة هذا الشهر</p>
            </div>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {data.employees.map((emp) => (
                <div
                  key={emp.EmpID}
                  className="bg-muted border border-border rounded-lg p-2"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-sm font-bold text-foreground truncate">
                          {emp.EmpName}
                        </span>
                        {emp.Job && (
                          <Badge variant="outline" className="text-[9px] h-4 px-1">
                            {emp.Job}
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
                        <span>{emp.DeductionCount} عملية</span>
                        <span className="text-destructive font-bold">
                          {emp.TotalDeductions?.toLocaleString('ar-EG-u-nu-latn')} ج.م
                        </span>
                      </div>
                    </div>
                    <Button
                      onClick={() => toggleEmployeeExpansion(emp.EmpID)}
                      variant="ghost"
                      size="sm"
                      className="p-1 h-6 w-6 text-muted-foreground hover:text-foreground"
                    >
                      {expandedEmployees.has(emp.EmpID) ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </Button>
                  </div>

                  {/* Expanded Details */}
                  {expandedEmployees.has(emp.EmpID) && (
                    <div className="mt-2 pt-2 border-t border-border">
                      <div className="text-[10px] text-muted-foreground space-y-1">
                        <div className="flex justify-between">
                          <span>أول خصم:</span>
                          <span>{new Date(emp.FirstDeductionDate).toLocaleDateString('ar-EG-u-nu-latn')}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>آخر خصم:</span>
                          <span>{new Date(emp.LastDeductionDate).toLocaleDateString('ar-EG-u-nu-latn')}</span>
                        </div>
                        <div className="mt-2">
                          <div className="font-medium text-foreground mb-1">تفاصيل الحركات القديمة:</div>
                          <div className="text-muted-foreground leading-relaxed">
                            {emp.DeductionDetails}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Refresh Button */}
          <div className="flex justify-center pt-2">
            <Button
              onClick={loadData}
              variant="outline"
              size="sm"
              className="text-xs border-border text-muted-foreground hover:border-muted-foreground/50 hover:text-foreground"
            >
              <RefreshCw className="w-3 h-3 ml-1" />
              تحديث
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
