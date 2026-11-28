'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Tabs, TabsContent, TabsList, TabsTrigger
} from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { 
  User, Clock, DollarSign, Link2, 
  Save, Loader2, CheckCircle2, AlertCircle, Copy, X, Briefcase, Phone, CreditCard, FileText, MessageCircle
} from 'lucide-react';
import type { Employee } from '@/lib/types';
import { JobType } from '@/lib/types';

interface EmployeeManagementModalProps {
  employee: Employee | null;
  open: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onOpenWorkHours?: (employee: Employee) => void;
}

interface EmployeeProfile {
  EmpID: number;
  EmpName: string;
  Job?: string;
  Mobile?: string;
  WhatsApp?: string;
  CardNO?: string;
  Notes?: string;
  isActive?: boolean;
  BaseSalary?: number;
  TargetCommissionPercent?: number;
  TargetMinSales?: number;
  DefaultCheckInTime?: string;
  DefaultCheckOutTime?: string;
  WorkScheduleNotes?: string;
  IsPayrollEnabled?: boolean;
  HourlyRate?: number;
  AdvanceExpINID?: number;
  AdvanceCatName?: string;
  RevenueExpINID?: number;
  RevenueCatName?: string;
}

interface WorkScheduleItem {
  DayOfWeek: number;
  IsWorkingDay: boolean;
  StartTime?: string;
  EndTime?: string;
  BreakStartTime?: string;
  BreakEndTime?: string;
  Notes?: string;
}

const DAY_NAMES = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const normalizeTime = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined || value === '' || value === 0 || value === '0') return '';
  const str = String(value).trim();
  if (!str || str === '0') return '';
  const match = str.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return '';
  const h = match[1].padStart(2, '0');
  const m = match[2];
  if (Number(h) > 23 || Number(m) > 59) return '';
  return `${h}:${m}`;
};

const normalizeSchedule = (rawSchedule: WorkScheduleItem[]): WorkScheduleItem[] => {
  return rawSchedule.map(day => ({
    ...day,
    StartTime: normalizeTime(day.StartTime),
    EndTime: normalizeTime(day.EndTime),
    BreakStartTime: normalizeTime(day.BreakStartTime),
    BreakEndTime: normalizeTime(day.BreakEndTime),
  }));
};

interface FinanceCategory {
  ExpINID: number;
  CatName: string;
}

// Hidden temporarily until leave management is connected to a reliable backend source.
// Days-off handlers and API calls remain available in the backend at:
//   /api/admin/employees/:id/days-off

export default function EmployeeManagementModal({ 
  employee, open, onClose, onRefresh, onOpenWorkHours: _onOpenWorkHours 
}: EmployeeManagementModalProps) {
  void _onOpenWorkHours;
  const [activeTab, setActiveTab] = useState('profile');
  
  // Profile state
  const [profile, setProfile] = useState<EmployeeProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [profileSuccess, setProfileSuccess] = useState('');

  // Schedule state (read-only legacy view)
  const [schedule, setSchedule] = useState<WorkScheduleItem[]>([]);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [scheduleSuccess, setScheduleSuccess] = useState('');
  const [, setHasSchedule] = useState(false);

  // Finance categories state
  const [advanceCategories, setAdvanceCategories] = useState<FinanceCategory[]>([]);
  const [revenueCategories, setRevenueCategories] = useState<FinanceCategory[]>([]);
  const [selectedAdvance, setSelectedAdvance] = useState<string>('');
  const [selectedRevenue, setSelectedRevenue] = useState<string>('');
  const [financeError, setFinanceError] = useState('');
  const [financeSuccess, setFinanceSuccess] = useState('');
  const [financeSaving, setFinanceSaving] = useState(false);

  // Payroll state
  const [payrollError, setPayrollError] = useState('');
  const [payrollSuccess, setPayrollSuccess] = useState('');
  const [payrollSaving, setPayrollSaving] = useState(false);

  // Copy schedule modal state
  const [copyModalOpen, setCopyModalOpen] = useState(false);
  const [sourceDay, setSourceDay] = useState<WorkScheduleItem | null>(null);
  const [selectedTargetDays, setSelectedTargetDays] = useState<number[]>([]);

  const resetState = useCallback(() => {
    setProfile(null);
    setSchedule([]);
    setHasSchedule(false);
    setSelectedAdvance('');
    setSelectedRevenue('');
    setProfileError('');
    setProfileSuccess('');
    setScheduleError('');
    setScheduleSuccess('');
    setFinanceError('');
    setFinanceSuccess('');
    setPayrollError('');
    setPayrollSuccess('');
    setCopyModalOpen(false);
    setSourceDay(null);
    setSelectedTargetDays([]);
  }, []);

  const loadFinanceCategories = useCallback(async () => {
    try {
      const [advRes, revRes] = await Promise.all([
        fetch('/api/finance/categories?type=مصروفات'),
        fetch('/api/finance/categories?type=ايرادات')
      ]);
      if (advRes.ok) {
        const advData = await advRes.json();
        setAdvanceCategories(Array.isArray(advData) ? advData : []);
      }
      if (revRes.ok) {
        const revData = await revRes.json();
        setRevenueCategories(Array.isArray(revData) ? revData : []);
      }
    } catch (error) {
      console.error('Error loading finance categories:', error);
    }
  }, []);

  const loadProfile = useCallback(async () => {
    if (!employee) return;
    setProfileLoading(true);
    setProfileError('');
    try {
      const response = await fetch(`/api/admin/employees/${employee.EmpID}/profile`);
      if (!response.ok) throw new Error('فشل تحميل بيانات الموظف');
      const data = await response.json();
      if (data.success) {
        setProfile({
          ...data.employee,
          DefaultCheckInTime: normalizeTime(data.employee.DefaultCheckInTime),
          DefaultCheckOutTime: normalizeTime(data.employee.DefaultCheckOutTime),
        });
        setSelectedAdvance(data.employee.AdvanceExpINID?.toString() || '');
        setSelectedRevenue(data.employee.RevenueExpINID?.toString() || '');
      } else {
        throw new Error(data.error || 'فشل تحميل بيانات الموظف');
      }
    } catch (error) {
      setProfileError('فشل تحميل بيانات الموظف');
      console.error(error);
    } finally {
      setProfileLoading(false);
    }
  }, [employee]);

  const loadSchedule = useCallback(async () => {
    if (!employee) return;
    setScheduleLoading(true);
    setScheduleError('');
    try {
      const response = await fetch(`/api/admin/employees/${employee.EmpID}/schedule`);
      if (!response.ok) throw new Error('فشل تحميل جدول العمل');
      const data = await response.json();
      if (data.success && Array.isArray(data.schedule)) {
        const normalized = normalizeSchedule(data.schedule);
        setSchedule(normalized);
        setHasSchedule(normalized.some((d: WorkScheduleItem) => d.StartTime || d.EndTime));
      } else {
        throw new Error(data.error || 'فشل تحميل جدول العمل');
      }
    } catch (error) {
      setScheduleError('فشل تحميل جدول العمل');
      console.error(error);
    } finally {
      setScheduleLoading(false);
    }
  }, [employee]);

  // Load employee data when modal opens or employee changes
  useEffect(() => {
    if (open && employee) {
      resetState();
      setActiveTab('profile');
      loadProfile();
      loadSchedule();
      loadFinanceCategories();
    }
  }, [open, employee, resetState, loadProfile, loadSchedule, loadFinanceCategories]);

  // Profile handlers
  const handleProfileSave = async () => {
    if (!profile) return;

    setProfileSaving(true);
    setProfileError('');
    setProfileSuccess('');

    try {
      const response = await fetch(`/api/admin/employees/${profile.EmpID}/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          EmpName: profile.EmpName,
          Job: profile.Job,
          Mobile: profile.Mobile,
          WhatsApp: profile.WhatsApp,
          CardNO: profile.CardNO,
          Notes: profile.Notes,
          isActive: profile.isActive,
        })
      });

      const data = await response.json();
      
      if (data.success) {
        setProfileSuccess('تم حفظ البيانات الأساسية بنجاح');
        setProfile({
          ...data.employee,
          DefaultCheckInTime: normalizeTime(data.employee.DefaultCheckInTime),
          DefaultCheckOutTime: normalizeTime(data.employee.DefaultCheckOutTime),
        });
        onRefresh();
      } else {
        setProfileError(data.error || 'خطأ في حفظ البيانات');
      }
    } catch {
      setProfileError('خطأ في الاتصال بالخادم');
    } finally {
      setProfileSaving(false);
    }
  };

  // Phase 1S — legacy weekly schedule editors removed (SoT = branch-schedule).
  const openBranchSchedule = () => {
    if (!profile?.EmpID) return;
    window.location.href = `/admin/hr/employees/${profile.EmpID}/branch-schedule`;
  };

  const handleCopySchedule = () => {
    if (!sourceDay || selectedTargetDays.length === 0) return;
    setSchedule((prev) =>
      prev.map((day) => {
        if (selectedTargetDays.includes(day.DayOfWeek)) {
          return {
            ...day,
            IsWorkingDay: sourceDay.IsWorkingDay,
            StartTime: sourceDay.StartTime,
            EndTime: sourceDay.EndTime,
            BreakStartTime: sourceDay.BreakStartTime,
            BreakEndTime: sourceDay.BreakEndTime,
            Notes: sourceDay.Notes,
          };
        }
        return day;
      }),
    );
    setHasSchedule(true);
    setCopyModalOpen(false);
    setSourceDay(null);
    setSelectedTargetDays([]);
  };

  const toggleTargetDay = (dayOfWeek: number) => {
    setSelectedTargetDays((prev) =>
      prev.includes(dayOfWeek) ? prev.filter((d) => d !== dayOfWeek) : [...prev, dayOfWeek],
    );
  };

  // Finance mapping handlers
  const handleFinanceSave = async () => {
    if (!profile) return;

    setFinanceSaving(true);
    setFinanceError('');
    setFinanceSuccess('');

    try {
      const response = await fetch(`/api/admin/employees/${profile.EmpID}/finance-map`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          advanceExpINID: selectedAdvance ? parseInt(selectedAdvance) : null,
          revenueExpINID: selectedRevenue ? parseInt(selectedRevenue) : null,
        })
      });

      if (!response.ok) {
        let errMsg = 'خطأ في حفظ الربط المالي';
        try { const d = await response.json(); errMsg = d.error || errMsg; } catch {}
        setFinanceError(errMsg);
        return;
      }

      const data = await response.json();
      
      if (data.success) {
        setFinanceSuccess('تم حفظ الربط المالي بنجاح');
        setProfile(prev => prev ? {
          ...prev,
          AdvanceExpINID: data.employee.AdvanceExpINID,
          AdvanceCatName: data.employee.AdvanceCatName,
          RevenueExpINID: data.employee.RevenueExpINID,
          RevenueCatName: data.employee.RevenueCatName,
        } : null);
        onRefresh();
      } else {
        setFinanceError(data.error || 'خطأ في حفظ الربط المالي');
      }
    } catch {
      setFinanceError('خطأ في الاتصال بالخادم');
    } finally {
      setFinanceSaving(false);
    }
  };

  // Payroll handlers
  const handlePayrollSave = async () => {
    if (!profile) return;

    setPayrollSaving(true);
    setPayrollError('');
    setPayrollSuccess('');

    try {
      const response = await fetch(`/api/payroll/employees/${profile.EmpID}/salary-settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dailyWage: profile.BaseSalary ?? 0,
          isPayrollEnabled: profile.IsPayrollEnabled ?? false,
          defaultCheckInTime: profile.DefaultCheckInTime || null,
          defaultCheckOutTime: profile.DefaultCheckOutTime || null,
          workScheduleNotes: profile.WorkScheduleNotes || null,
        })
      });

      if (!response.ok) {
        let errMsg = 'خطأ في حفظ إعدادات المرتب';
        try { const d = await response.json(); errMsg = d.error || errMsg; } catch {}
        setPayrollError(errMsg);
        return;
      }

      const data = await response.json();
      
      if (data.success && data.employee) {
        setPayrollSuccess('تم حفظ إعدادات المرتب بنجاح');
        setProfile(prev => prev ? {
          ...prev,
          BaseSalary: data.employee.BaseSalary ?? data.employee.Salary,
          IsPayrollEnabled: data.employee.IsPayrollEnabled,
          DefaultCheckInTime: normalizeTime(data.employee.DefaultCheckInTime),
          DefaultCheckOutTime: normalizeTime(data.employee.DefaultCheckOutTime),
          WorkScheduleNotes: data.employee.WorkScheduleNotes,
          HourlyRate: data.employee.HourlyRate,
        } : null);
        onRefresh();
      } else {
        setPayrollError(data.error || 'خطأ في حفظ إعدادات المرتب');
      }
    } catch {
      setPayrollError('خطأ في الاتصال بالخادم');
    } finally {
      setPayrollSaving(false);
    }
  };

  if (!employee) {
    return null;
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onClose}>
        <DialogContent className="w-[95vw] max-w-7xl max-h-[90vh] h-[90vh] p-0 overflow-hidden border border-border bg-card flex flex-col" dir="rtl">
          <DialogHeader className="px-6 py-4 border-b border-border bg-surface-muted shrink-0">
            <DialogTitle className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-warning-soft rounded-lg">
                  <User className="w-6 h-6 text-warning" />
                </div>
                <div>
                  <div className="text-lg font-semibold text-foreground">
                    {profileLoading ? 'جاري التحميل...' : (profile?.EmpName || employee.EmpName)}
                  </div>
                  <div className="flex items-center gap-2 text-sm text-muted-foreground mt-0.5">
                    <Briefcase className="w-3.5 h-3.5" />
                    <span>{profile?.Job || employee.Job || '—'}</span>
                    <Badge 
                      variant={profile?.isActive ? 'default' : 'secondary'}
                      className={profile?.isActive 
                        ? 'bg-success-soft text-success border-success/20' 
                        : 'bg-surface-muted text-muted-foreground border-border'
                      }
                    >
                      {profile?.isActive ? 'نشط' : 'غير نشط'}
                    </Badge>
                  </div>
                </div>
              </div>
              <Button 
                variant="ghost" 
                size="icon" 
                onClick={onClose} 
                className="text-muted-foreground hover:text-foreground hover:bg-surface-muted"
              >
                <X className="w-5 h-5" />
              </Button>
            </DialogTitle>
          </DialogHeader>

          <div className="flex flex-col flex-1 min-h-0">
            <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-col h-full">
              <TabsList className="mx-6 mt-4 mb-0 w-full flex-wrap justify-start bg-surface-muted border border-border p-1 rounded-lg shrink-0">
                <TabsTrigger value="profile" className="flex items-center gap-2 data-[state=active]:bg-primary-soft data-[state=active]:text-primary text-muted-foreground px-4 py-2 rounded-md text-sm transition-all">
                  <User className="w-4 h-4" />
                  <span>البيانات الأساسية</span>
                </TabsTrigger>
                <TabsTrigger value="schedule" className="flex items-center gap-2 data-[state=active]:bg-primary-soft data-[state=active]:text-primary text-muted-foreground px-4 py-2 rounded-md text-sm transition-all">
                  <Clock className="w-4 h-4" />
                  <span>مواعيد العمل</span>
                </TabsTrigger>
                <TabsTrigger value="finance" className="flex items-center gap-2 data-[state=active]:bg-primary-soft data-[state=active]:text-primary text-muted-foreground px-4 py-2 rounded-md text-sm transition-all">
                  <Link2 className="w-4 h-4" />
                  <span>الربط المالي</span>
                </TabsTrigger>
                <TabsTrigger value="payroll" className="flex items-center gap-2 data-[state=active]:bg-primary-soft data-[state=active]:text-primary text-muted-foreground px-4 py-2 rounded-md text-sm transition-all">
                  <DollarSign className="w-4 h-4" />
                  <span>إعدادات المرتب</span>
                </TabsTrigger>
              </TabsList>

              <div className="flex-1 overflow-hidden p-6">
                {/* Profile Tab */}
                <TabsContent value="profile" className="h-full overflow-y-auto pr-2 mt-0 data-[state=inactive]:hidden">
                  <div className="space-y-6 max-w-4xl">
                    {profileLoading ? (
                      <div className="flex items-center justify-center py-16">
                        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
                      </div>
                    ) : (
                      <>
                        <div className="bg-surface-muted rounded-lg p-6 border border-border">
                          <h3 className="text-base font-semibold text-foreground mb-4 flex items-center gap-2">
                            <User className="w-5 h-5 text-warning" />
                            البيانات الأساسية
                          </h3>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="space-y-2">
                              <Label htmlFor="empName" className="text-foreground">الاسم *</Label>
                              <Input
                                id="empName"
                                value={profile?.EmpName || ''}
                                onChange={(e) => setProfile(prev => prev ? { ...prev, EmpName: e.target.value } : null)}
                                className="bg-card border-border text-foreground placeholder:text-muted-foreground focus:border-warning/30 h-11"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="job" className="text-foreground">الوظيفة</Label>
                              <Select
                                value={profile?.Job || ''}
                                onValueChange={(value) => setProfile(prev => prev ? { ...prev, Job: value } : null)}
                              >
                                <SelectTrigger className="bg-card border-border text-foreground h-11">
                                  <SelectValue placeholder="اختر الوظيفة" />
                                </SelectTrigger>
                                <SelectContent className="bg-card border-border max-h-72">
                                  {Object.values(JobType).map(job => (
                                    <SelectItem key={job} value={job} className="text-foreground">{job}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="mobile" className="text-foreground flex items-center gap-1">
                                <Phone className="w-3.5 h-3.5" />
                                رقم الموبايل
                              </Label>
                              <Input
                                id="mobile"
                                value={profile?.Mobile || ''}
                                onChange={(e) => setProfile(prev => prev ? { ...prev, Mobile: e.target.value } : null)}
                                className="bg-card border-border text-foreground placeholder:text-muted-foreground h-11"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="whatsapp" className="text-foreground flex items-center gap-1">
                                <MessageCircle className="w-3.5 h-3.5" />
                                رقم الواتساب
                              </Label>
                              <Input
                                id="whatsapp"
                                value={profile?.WhatsApp || ''}
                                onChange={(e) => setProfile(prev => prev ? { ...prev, WhatsApp: e.target.value } : null)}
                                placeholder="لتأكيد الفواتير بعد البيع"
                                className="bg-card border-border text-foreground placeholder:text-muted-foreground h-11"
                                dir="ltr"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor="cardNo" className="text-foreground flex items-center gap-1">
                                <CreditCard className="w-3.5 h-3.5" />
                                رقم الكارت
                              </Label>
                              <Input
                                id="cardNo"
                                value={profile?.CardNO || ''}
                                onChange={(e) => setProfile(prev => prev ? { ...prev, CardNO: e.target.value } : null)}
                                className="bg-card border-border text-foreground placeholder:text-muted-foreground h-11"
                              />
                            </div>
                            <div className="space-y-2 md:col-span-2">
                              <Label htmlFor="notes" className="text-foreground flex items-center gap-1">
                                <FileText className="w-3.5 h-3.5" />
                                ملاحظات
                              </Label>
                              <Textarea
                                id="notes"
                                value={profile?.Notes || ''}
                                onChange={(e) => setProfile(prev => prev ? { ...prev, Notes: e.target.value } : null)}
                                rows={3}
                                className="bg-card border-border text-foreground placeholder:text-muted-foreground resize-none"
                              />
                            </div>
                            <div className="space-y-2">
                              <Label className="text-foreground">الحالة</Label>
                              <div className="flex items-center gap-3 h-11">
                                <Switch
                                  checked={profile?.isActive ?? true}
                                  onCheckedChange={(checked) => setProfile(prev => prev ? { ...prev, isActive: checked } : null)}
                                  className="data-[state=checked]:bg-primary"
                                />
                                <span className="text-foreground">{profile?.isActive ? 'نشط' : 'غير نشط'}</span>
                              </div>
                            </div>
                          </div>
                        </div>

                        {profileError && (
                          <div className="flex items-center gap-3 p-4 bg-destructive-soft border border-destructive/30 rounded-lg text-destructive">
                            <AlertCircle className="w-5 h-5 flex-shrink-0" />
                            <span className="font-medium">{profileError}</span>
                          </div>
                        )}

                        {profileSuccess && (
                          <div className="flex items-center gap-3 p-4 bg-success-soft border border-success/30 rounded-lg text-success">
                            <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
                            <span className="font-medium">{profileSuccess}</span>
                          </div>
                        )}

                        <Button 
                          onClick={handleProfileSave} 
                          disabled={profileSaving || !profile} 
                          className="w-full h-11 bg-primary hover:bg-primary-hover text-primary-foreground font-semibold rounded-lg transition-all disabled:opacity-50"
                        >
                          {profileSaving ? (
                            <><Loader2 className="w-5 h-5 animate-spin ml-2" /> جاري الحفظ...</>
                          ) : (
                            <><Save className="w-5 h-5 ml-2" /> حفظ البيانات الأساسية</>
                          )}
                        </Button>
                      </>
                    )}
                  </div>
                </TabsContent>

                {/* Schedule Tab */}
                <TabsContent value="schedule" className="h-full overflow-y-auto pr-2 mt-0 data-[state=inactive]:hidden">
                  <div className="space-y-6">
                    {scheduleLoading ? (
                      <div className="flex items-center justify-center py-16">
                        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2 p-3 bg-warning-soft border border-warning/20 rounded-lg text-warning text-sm">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>
                            العرض للتوافق فقط (TblEmpWorkSchedule). المصدر التشغيلي هو مواعيد الفروع —
                            لا يمكن الحفظ من هذا التبويب.
                          </span>
                        </div>
                        <Button
                          onClick={openBranchSchedule}
                          className="w-full h-11 bg-primary hover:bg-primary-hover text-primary-foreground font-semibold rounded-lg"
                        >
                          <Clock className="w-5 h-5 ml-2" />
                          الفروع ومواعيد العمل
                        </Button>

                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                          {schedule.map((day) => (
                            <div 
                              key={day.DayOfWeek} 
                              className={`bg-surface-muted rounded-lg p-4 border border-border transition-opacity ${!day.IsWorkingDay ? 'opacity-75' : ''}`}
                            >
                              <div className="flex items-center justify-between mb-4">
                                <div className="flex items-center gap-2">
                                  <span className={`font-medium ${day.IsWorkingDay ? 'text-foreground' : 'text-muted-foreground'}`}>
                                    {DAY_NAMES[day.DayOfWeek]}
                                  </span>
                                </div>
                                <Badge 
                                  variant={day.IsWorkingDay ? 'default' : 'secondary'}
                                  className={day.IsWorkingDay 
                                    ? 'bg-success-soft text-success border-success/20' 
                                    : 'bg-surface-muted text-muted-foreground border-border'
                                  }
                                >
                                  {day.IsWorkingDay ? 'عمل' : 'إجازة'}
                                </Badge>
                              </div>
                              
                              {day.IsWorkingDay && (
                                <div className="grid grid-cols-2 gap-3 mb-3">
                                  <div className="space-y-1">
                                    <Label className="text-xs text-muted-foreground">وقت البدء</Label>
                                    <Input
                                      type="time"
                                      value={normalizeTime(day.StartTime)}
                                      disabled
                                      readOnly
                                      className="bg-card border-border text-foreground h-9 text-center opacity-80"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <Label className="text-xs text-muted-foreground">وقت الانتهاء</Label>
                                    <Input
                                      type="time"
                                      value={normalizeTime(day.EndTime)}
                                      disabled
                                      readOnly
                                      className="bg-card border-border text-foreground h-9 text-center opacity-80"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <Label className="text-xs text-muted-foreground">بداية الراحة</Label>
                                    <Input
                                      type="time"
                                      value={normalizeTime(day.BreakStartTime)}
                                      disabled
                                      readOnly
                                      className="bg-card border-border text-foreground h-9 text-center opacity-80"
                                    />
                                  </div>
                                  <div className="space-y-1">
                                    <Label className="text-xs text-muted-foreground">نهاية الراحة</Label>
                                    <Input
                                      type="time"
                                      value={normalizeTime(day.BreakEndTime)}
                                      disabled
                                      readOnly
                                      className="bg-card border-border text-foreground h-9 text-center opacity-80"
                                    />
                                  </div>
                                </div>
                              )}
                              
                              <div className="space-y-1">
                                <Label className="text-xs text-muted-foreground">ملاحظات</Label>
                                <Input
                                  value={day.Notes || ''}
                                  disabled
                                  readOnly
                                  placeholder="—"
                                  className="bg-card border-border text-foreground placeholder:text-muted-foreground h-9 opacity-80"
                                />
                              </div>
                            </div>
                          ))}
                        </div>
                      </>
                    )}

                    {scheduleError && (
                      <div className="flex items-center gap-3 p-4 bg-destructive-soft border border-destructive/30 rounded-lg text-destructive">
                        <AlertCircle className="w-5 h-5 flex-shrink-0" />
                        <span className="font-medium">{scheduleError}</span>
                      </div>
                    )}

                    {scheduleSuccess && (
                      <div className="flex items-center gap-3 p-4 bg-success-soft border border-success/30 rounded-lg text-success">
                        <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
                        <span className="font-medium">{scheduleSuccess}</span>
                      </div>
                    )}

                    <Button
                      onClick={openBranchSchedule}
                      className="w-full h-11 bg-primary hover:bg-primary-hover text-primary-foreground font-semibold rounded-lg"
                    >
                      <Clock className="w-5 h-5 ml-2" />
                      الفروع ومواعيد العمل
                    </Button>
                  </div>
                </TabsContent>

                {/* Finance Tab */}
                <TabsContent value="finance" className="h-full overflow-y-auto pr-2 mt-0 data-[state=inactive]:hidden">
                  <div className="space-y-6 max-w-4xl">
                    <div className="bg-surface-muted rounded-lg p-6 border border-border">
                      <h3 className="text-base font-semibold text-foreground mb-4 flex items-center gap-2">
                        <Link2 className="w-5 h-5 text-success" />
                        الربط المالي
                      </h3>
                      
                      <div className="mb-6">
                        <div className="flex items-center gap-2 mb-2">
                          <span className="text-sm text-muted-foreground">حالة الربط:</span>
                          {profile?.AdvanceExpINID && profile?.RevenueExpINID ? (
                            <Badge className="bg-success-soft text-success border-success/20">كامل</Badge>
                          ) : profile?.AdvanceExpINID || profile?.RevenueExpINID ? (
                            <Badge className="bg-warning-soft text-warning border-warning/20">جزئي</Badge>
                          ) : (
                            <Badge className="bg-destructive-soft text-destructive border-destructive/20">غير مربوط</Badge>
                          )}
                        </div>
                        {(!profile?.AdvanceExpINID || !profile?.RevenueExpINID) && (
                          <div className="flex items-center gap-2 p-3 bg-warning-soft border border-warning/20 rounded-lg text-warning text-sm">
                            <AlertCircle className="w-4 h-4 flex-shrink-0" />
                            <span>الربط المالي ناقص. اختر تصنيف السلفة والإيراد لإكمال الربط.</span>
                          </div>
                        )}
                      </div>
                      
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label className="text-foreground">تصنيف السلفة</Label>
                          <Select value={selectedAdvance} onValueChange={setSelectedAdvance}>
                            <SelectTrigger className="bg-card border-border text-foreground h-11">
                              <SelectValue placeholder="اختر تصنيف السلفة" />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border max-h-72">
                              {advanceCategories.map(cat => (
                                <SelectItem key={cat.ExpINID} value={cat.ExpINID.toString()} className="text-foreground">
                                  {cat.CatName}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {profile?.AdvanceCatName && (
                            <p className="text-xs text-muted-foreground">الحالي: {profile.AdvanceCatName}</p>
                          )}
                        </div>
                        <div className="space-y-2">
                          <Label className="text-foreground">تصنيف الإيراد</Label>
                          <Select value={selectedRevenue} onValueChange={setSelectedRevenue}>
                            <SelectTrigger className="bg-card border-border text-foreground h-11">
                              <SelectValue placeholder="اختر تصنيف الإيراد" />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border max-h-72">
                              {revenueCategories.map(cat => (
                                <SelectItem key={cat.ExpINID} value={cat.ExpINID.toString()} className="text-foreground">
                                  {cat.CatName}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {profile?.RevenueCatName && (
                            <p className="text-xs text-muted-foreground">الحالي: {profile.RevenueCatName}</p>
                          )}
                        </div>
                      </div>
                    </div>

                    {financeError && (
                      <div className="flex items-center gap-3 p-4 bg-destructive-soft border border-destructive/30 rounded-lg text-destructive">
                        <AlertCircle className="w-5 h-5 flex-shrink-0" />
                        <span className="font-medium">{financeError}</span>
                      </div>
                    )}

                    {financeSuccess && (
                      <div className="flex items-center gap-3 p-4 bg-success-soft border border-success/30 rounded-lg text-success">
                        <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
                        <span className="font-medium">{financeSuccess}</span>
                      </div>
                    )}

                    <Button 
                      onClick={handleFinanceSave} 
                      disabled={financeSaving || !profile} 
                      className="w-full h-11 bg-primary hover:bg-primary-hover text-primary-foreground font-semibold rounded-lg transition-all disabled:opacity-50"
                    >
                      {financeSaving ? (
                        <><Loader2 className="w-5 h-5 animate-spin ml-2" /> جاري الحفظ...</>
                      ) : (
                        <><Save className="w-5 h-5 ml-2" /> حفظ الربط المالي</>
                      )}
                    </Button>
                  </div>
                </TabsContent>

                {/* Payroll Tab */}
                <TabsContent value="payroll" className="h-full overflow-y-auto pr-2 mt-0 data-[state=inactive]:hidden">
                  <div className="space-y-6 max-w-4xl">
                    <div className="bg-surface-muted rounded-lg p-6 border border-border">
                      <h3 className="text-base font-semibold text-foreground mb-4 flex items-center gap-2">
                        <DollarSign className="w-5 h-5 text-destructive" />
                        إعدادات المرتب
                      </h3>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label className="text-foreground">الراتب اليومي / الأساسي</Label>
                          <Input
                            type="number"
                            value={profile?.BaseSalary || ''}
                            onChange={(e) => setProfile(prev => prev ? { ...prev, BaseSalary: parseFloat(e.target.value) || 0 } : null)}
                            className="bg-card border-border text-foreground h-11"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-foreground">سعر الساعة</Label>
                          <Input
                            type="number"
                            value={profile?.HourlyRate || ''}
                            disabled
                            className="bg-card border-border text-muted-foreground h-11 disabled:opacity-70"
                          />
                          <p className="text-xs text-muted-foreground">يُحسب تلقائيًا من الراتب اليومي</p>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-foreground">وقت الحضور الافتراضي</Label>
                          <Input
                            type="time"
                            value={normalizeTime(profile?.DefaultCheckInTime)}
                            onChange={(e) => setProfile(prev => prev ? { ...prev, DefaultCheckInTime: e.target.value } : null)}
                            className="bg-card border-border text-foreground h-11 text-center"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-foreground">وقت الانصراف الافتراضي</Label>
                          <Input
                            type="time"
                            value={normalizeTime(profile?.DefaultCheckOutTime)}
                            onChange={(e) => setProfile(prev => prev ? { ...prev, DefaultCheckOutTime: e.target.value } : null)}
                            className="bg-card border-border text-foreground h-11 text-center"
                          />
                          {profile?.DefaultCheckInTime && profile?.DefaultCheckOutTime && normalizeTime(profile.DefaultCheckOutTime) < normalizeTime(profile.DefaultCheckInTime) && (
                            <p className="text-xs text-info flex items-center gap-1">
                              <AlertCircle className="w-3 h-3" />
                              الدوام يمتد لليوم التالي
                            </p>
                          )}
                        </div>
                        <div className="space-y-2">
                          <Label className="text-foreground">حالة تفعيل الرواتب</Label>
                          <div className="flex items-center gap-3 h-11">
                            <Switch
                              checked={profile?.IsPayrollEnabled || false}
                              onCheckedChange={(checked) => setProfile(prev => prev ? { ...prev, IsPayrollEnabled: checked } : null)}
                              className="data-[state=checked]:bg-primary"
                            />
                            <span className="text-foreground">{profile?.IsPayrollEnabled ? 'مفعل' : 'معطل'}</span>
                          </div>
                        </div>
                        <div className="space-y-2 md:col-span-2">
                          <Label className="text-foreground">ملاحظات جدول العمل</Label>
                          <Textarea
                            value={profile?.WorkScheduleNotes || ''}
                            onChange={(e) => setProfile(prev => prev ? { ...prev, WorkScheduleNotes: e.target.value } : null)}
                            rows={2}
                            className="bg-card border-border text-foreground placeholder:text-muted-foreground resize-none"
                          />
                        </div>
                      </div>
                    </div>

                    {payrollError && (
                      <div className="flex items-center gap-3 p-4 bg-destructive-soft border border-destructive/30 rounded-lg text-destructive">
                        <AlertCircle className="w-5 h-5 flex-shrink-0" />
                        <span className="font-medium">{payrollError}</span>
                      </div>
                    )}

                    {payrollSuccess && (
                      <div className="flex items-center gap-3 p-4 bg-success-soft border border-success/30 rounded-lg text-success">
                        <CheckCircle2 className="w-5 h-5 flex-shrink-0" />
                        <span className="font-medium">{payrollSuccess}</span>
                      </div>
                    )}

                    <Button 
                      onClick={handlePayrollSave} 
                      disabled={payrollSaving || !profile} 
                      className="w-full h-11 bg-destructive hover:bg-destructive/90 text-destructive-foreground font-semibold rounded-lg transition-all disabled:opacity-50"
                    >
                      {payrollSaving ? (
                        <><Loader2 className="w-5 h-5 animate-spin ml-2" /> جاري الحفظ...</>
                      ) : (
                        <><Save className="w-5 h-5 ml-2" /> حفظ إعدادات المرتب</>
                      )}
                    </Button>
                  </div>
                </TabsContent>
              </div>
            </Tabs>
          </div>
        </DialogContent>
      </Dialog>

      {/* Copy Schedule Modal */}
      <Dialog open={copyModalOpen} onOpenChange={setCopyModalOpen}>
        <DialogContent className="sm:max-w-md border border-border bg-card" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <Copy className="w-5 h-5 text-warning" />
              نسخ مواعيد العمل
            </DialogTitle>
          </DialogHeader>

          {sourceDay && (
            <div className="space-y-4">
              <div className="bg-surface-muted rounded-lg p-4 border border-border">
                <h4 className="font-semibold text-foreground mb-2">مصدر النسخ:</h4>
                <div className="text-sm text-foreground">
                  <p><span className="font-medium">اليوم:</span> {DAY_NAMES[sourceDay.DayOfWeek]}</p>
                  {sourceDay.IsWorkingDay ? (
                    <>
                      <p><span className="font-medium">وقت العمل:</span> {normalizeTime(sourceDay.StartTime)} - {normalizeTime(sourceDay.EndTime)}</p>
                      {sourceDay.BreakStartTime && sourceDay.BreakEndTime && (
                        <p><span className="font-medium">وقت الراحة:</span> {normalizeTime(sourceDay.BreakStartTime)} - {normalizeTime(sourceDay.BreakEndTime)}</p>
                      )}
                      {sourceDay.Notes && <p><span className="font-medium">ملاحظات:</span> {sourceDay.Notes}</p>}
                    </>
                  ) : (
                    <p className="text-warning">إجازة</p>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <h4 className="font-semibold text-foreground">اختر الأيام التي تريد النسخ إليها:</h4>
                <div className="grid grid-cols-2 gap-2">
                  {schedule
                    .filter(day => day.DayOfWeek !== sourceDay.DayOfWeek)
                    .map(day => (
                      <Button
                        key={day.DayOfWeek}
                        variant={selectedTargetDays.includes(day.DayOfWeek) ? "default" : "outline"}
                        onClick={() => toggleTargetDay(day.DayOfWeek)}
                        className={`justify-start h-auto p-3 ${
                          selectedTargetDays.includes(day.DayOfWeek)
                            ? 'bg-primary hover:bg-primary-hover text-primary-foreground'
                            : 'bg-surface-muted border-border text-foreground hover:bg-surface-muted'
                        }`}
                      >
                        <div className="text-right">
                          <div className="font-medium">{DAY_NAMES[day.DayOfWeek]}</div>
                          <div className="text-xs opacity-70">
                            {day.IsWorkingDay ? `${normalizeTime(day.StartTime) || '--'} - ${normalizeTime(day.EndTime) || '--'}` : 'إجازة'}
                          </div>
                        </div>
                      </Button>
                    ))}
                </div>
              </div>

              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    const workDays = schedule
                      .filter(day => day.DayOfWeek !== sourceDay.DayOfWeek && day.IsWorkingDay)
                      .map(day => day.DayOfWeek);
                    setSelectedTargetDays(workDays);
                  }}
                  className="flex-1 border-border text-foreground hover:bg-surface-muted"
                >
                  أيام العمل فقط
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setSelectedTargetDays([])}
                  className="flex-1 border-border text-foreground hover:bg-surface-muted"
                >
                  إلغاء التحديد
                </Button>
              </div>

              <div className="flex gap-2 pt-2">
                <Button
                  variant="outline"
                  onClick={() => setCopyModalOpen(false)}
                  className="flex-1 border-border text-foreground hover:bg-surface-muted"
                >
                  إلغاء
                </Button>
                <Button
                  onClick={handleCopySchedule}
                  disabled={selectedTargetDays.length === 0}
                  className="flex-1 bg-primary hover:bg-primary-hover text-primary-foreground"
                >
                  نسخ إلى {selectedTargetDays.length} يوم
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
