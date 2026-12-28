'use client';

import {
  Plus,
  Zap,
  CalendarPlus,
  CalendarClock,
  AlertTriangle,
  TicketPlus,
  Loader2,
  Globe,
  Building2,
  Users,
  ArrowLeftRight,
  MoreHorizontal,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { DateNavigator } from './DateNavigator';
import { EnvironmentControls } from './EnvironmentControls';
import { SalonMusicPanel } from './SalonMusicPanel';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export type OpsBranchScope = 'active' | 'all' | number;
export type OpsPresenceFilter = 'present' | 'all';

export type OpsBranchOption = {
  branchId: number;
  branchCode: string;
  branchName: string;
  shortName?: string | null;
};

interface Props {
  date: string;
  dateLabel: string;
  loading?: boolean;
  settlingExpired?: boolean;
  voiceEnabled: boolean;
  musicExpanded: boolean;
  publicBookingEnabled: boolean;
  publicBookingToggleLoading?: boolean;
  /** Branch filter — default all branches */
  branchScope: OpsBranchScope;
  presenceFilter: OpsPresenceFilter;
  branchOptions: OpsBranchOption[];
  activeBranchLabel?: string;
  onBranchScopeChange: (scope: OpsBranchScope) => void;
  onPresenceFilterChange: (presence: OpsPresenceFilter) => void;
  onPrevDay: () => void;
  onNextDay: () => void;
  onToday: () => void;
  onDateSelect?: (date: string) => void;
  onRefresh: () => void;
  onQuickQueue?: () => void;
  quickQueueLoading?: boolean;
  onCreateQueue: () => void;
  onFindNearestQueue?: () => void;
  onCreateBooking: () => void;
  onScheduleControl?: () => void;
  /** «المواعيد»: shown only when the appointments screen is on. */
  onAppointments?: () => void;
  onTemporaryTransfer?: () => void;
  onAffectedBookings?: () => void;
  affectedBookingsCount?: number;
  onSettleExpired?: () => void;
  onEnableVoice: () => void;
  onDisableVoice: () => void;
  onToggleMusic: () => void;
  onTogglePublicBooking: () => void;
}

const toolbarBtn =
  'h-10 min-h-10 md:h-7 md:min-h-0 gap-1 whitespace-nowrap rounded-md px-2 text-[11px] font-semibold transition-all duration-150 focus-visible:ring-2 active:scale-[0.99] [&_svg]:size-3';

const toolbarAdminBtn =
  'h-10 min-h-10 md:h-7 md:min-h-0 gap-1 rounded-md px-2 text-[11px] font-medium whitespace-nowrap transition-all duration-150 [&_svg]:size-3';

const toolbarDivider = 'h-5 w-px shrink-0 bg-border/50';

const selectClass =
  'h-10 min-h-10 md:h-7 md:min-h-0 rounded-md border border-border/60 bg-background/60 px-2 text-[11px] font-medium text-foreground outline-none transition-colors hover:bg-surface-muted/50 focus-visible:ring-2 focus-visible:ring-primary/30';

export function OperationsControlPanel({
  date,
  dateLabel,
  loading,
  settlingExpired,
  voiceEnabled,
  musicExpanded,
  publicBookingEnabled,
  publicBookingToggleLoading,
  branchScope,
  presenceFilter,
  branchOptions,
  activeBranchLabel,
  onBranchScopeChange,
  onPresenceFilterChange,
  onPrevDay,
  onNextDay,
  onToday,
  onDateSelect,
  onRefresh,
  onQuickQueue,
  quickQueueLoading,
  onCreateQueue,
  onFindNearestQueue,
  onCreateBooking,
  onScheduleControl,
  onAppointments,
  onTemporaryTransfer,
  onAffectedBookings,
  affectedBookingsCount,
  onSettleExpired,
  onEnableVoice,
  onDisableVoice,
  onToggleMusic,
  onTogglePublicBooking,
}: Props) {
  const handleToggleVoice = () => {
    if (voiceEnabled) onDisableVoice();
    else onEnableVoice();
  };

  const branchSelectValue =
    branchScope === 'all' ? 'all' : branchScope === 'active' ? 'active' : String(branchScope);

  return (
    <section className="flex shrink-0 flex-col gap-1">
      <div
        className={cn(
          'flex flex-col gap-1 overflow-hidden rounded-lg border border-border/40',
          'bg-surface-muted/20 px-1.5 py-1 shadow-none backdrop-blur-sm',
          'md:flex-row md:items-center md:gap-2 md:px-2',
        )}
      >
        {/* Filters + date */}
        <div className="flex min-w-0 flex-wrap items-center gap-1 md:shrink-0 md:gap-1.5">
          <label className="inline-flex min-w-0 flex-[1_1_100%] items-center gap-1 sm:flex-none">
            <Building2 className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            <span className="sr-only">الفرع</span>
            <select
              className={cn(
                selectClass,
                'w-full min-w-0 ps-3 pe-10 sm:max-w-[160px] md:max-w-[140px] md:ps-2 md:pe-2',
              )}
              value={branchSelectValue}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'all') onBranchScopeChange('all');
                else if (v === 'active') onBranchScopeChange('active');
                else onBranchScopeChange(Number(v));
              }}
              aria-label="فلتر الفرع"
            >
              <option value="all">كل الفروع</option>
              <option value="active">
                فرعي الحالي{activeBranchLabel ? ` — ${activeBranchLabel}` : ''}
              </option>
              {branchOptions.map((b) => (
                <option key={b.branchId} value={String(b.branchId)}>
                  {b.shortName || b.branchName}
                </option>
              ))}
            </select>
          </label>

          {/* Full-width row on mobile: at the forced 16px select font the
              "الحاضرين اليوم فقط" label cannot fit a capped half-row select
              and clipped at the chevron. pe-10 reserves chevron room at the
              inline-end (left in RTL). */}
          <label className="inline-flex min-w-0 flex-[1_1_100%] items-center gap-1 sm:flex-none">
            <Users className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            <span className="sr-only">الصنايعية</span>
            <select
              className={cn(
                selectClass,
                'w-full min-w-0 ps-3 pe-10 sm:min-w-[232px] md:min-w-0 md:max-w-[178px] md:ps-2 md:pe-2',
              )}
              value={presenceFilter}
              onChange={(e) =>
                onPresenceFilterChange(e.target.value === 'all' ? 'all' : 'present')
              }
              aria-label="فلتر الحضور"
            >
              <option value="present">الحاضرين اليوم فقط</option>
              <option value="all">كل الصنايعية</option>
            </select>
          </label>

        <span className={cn(toolbarDivider, 'hidden sm:block')} aria-hidden />

        <DateNavigator
          date={date}
          dateLabel={dateLabel}
          loading={loading}
          onPrevDay={onPrevDay}
          onNextDay={onNextDay}
          onToday={onToday}
          onDateSelect={onDateSelect}
          onRefresh={onRefresh}
          toolbar
          className="min-w-0 flex-[1_1_100%] sm:flex-1 md:flex-none"
        />
        </div>

        <span className={cn(toolbarDivider, 'hidden lg:block')} aria-hidden />

        {/* All actions in one compact scrollable strip */}
        <div
          className={cn(
            'scroll-fade-x flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pe-4',
            '[-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          )}
        >
          {onQuickQueue && (
            <Button
              type="button"
              onClick={onQuickQueue}
              disabled={quickQueueLoading}
              aria-label="عمل دور سريع"
              aria-busy={quickQueueLoading}
              title="حلاقة شعر 30 دقيقة مع أقرب حلاق متاح وطباعة فورية"
              className={cn(
                toolbarBtn,
                'border border-border/70 bg-background/40 font-semibold text-foreground hover:bg-surface-muted/60',
              )}
            >
              {quickQueueLoading ? (
                <Loader2 className="size-3 shrink-0 animate-spin" />
              ) : (
                <TicketPlus className="shrink-0" />
              )}
              {quickQueueLoading ? 'جارٍ...' : 'دور سريع'}
            </Button>
          )}

          <Button
            type="button"
            onClick={onCreateQueue}
            className={cn(
              toolbarBtn,
              'hidden bg-primary font-bold text-primary-foreground hover:bg-primary/90 md:inline-flex',
            )}
          >
            <Plus className="shrink-0" />
            إنشاء دور
          </Button>

          {onFindNearestQueue && (
            <Button
              type="button"
              onClick={onFindNearestQueue}
              className={cn(
                toolbarBtn,
                'border border-border/70 bg-background/40 font-semibold text-foreground hover:bg-surface-muted/60',
              )}
            >
              <Zap className="shrink-0" />
              إيجاد أقرب دور
            </Button>
          )}

          <Button
            type="button"
            onClick={onCreateBooking}
            className={cn(
              toolbarBtn,
              'hidden md:inline-flex',
              'border border-border/70 bg-background/40 font-semibold text-foreground hover:bg-surface-muted/60',
            )}
          >
            <CalendarPlus className="shrink-0" />
            إنشاء حجز
          </Button>

          {onAppointments && (
            <Button
              type="button"
              onClick={onAppointments}
              className={cn(
                toolbarBtn,
                'border border-primary/50 bg-primary/10 font-semibold text-foreground hover:bg-primary/15',
              )}
              title="مين شغال امتى: غياب، تأخير، بريك، فرع تاني، ساعات الفرع"
            >
              <CalendarClock className="shrink-0" />
              المواعيد
            </Button>
          )}

          {/* Declutter (Worker E): day-admin actions (public-booking toggle,
              schedule control, transfer, affected bookings, settle-expired)
              moved from 5 competing toolbar buttons into one «إدارة اليوم»
              overflow menu. Affected-bookings stays visible ONLY when its
              count > 0 (it then drives a decision); settle-expired is the
              destructive item, separated at the menu bottom. */}
          {onAffectedBookings &&
            typeof affectedBookingsCount === 'number' &&
            affectedBookingsCount > 0 && (
              <Button
                type="button"
                variant="outline"
                onClick={onAffectedBookings}
                className={cn(
                  toolbarAdminBtn,
                  'border-warning/35 bg-warning-soft text-warning hover:bg-warning/10',
                )}
                title="الحجوزات التي تحتاج إجراء بسبب غياب أو تعديل جدول"
              >
                <AlertTriangle />
                <span className="hidden min-[1100px]:inline">حجوزات تحتاج إجراء</span>
                <span className="min-[1100px]:hidden">حجوزات</span>
                <span className="rounded-full bg-warning px-1 text-[9px] font-bold text-warning-foreground">
                  {affectedBookingsCount}
                </span>
              </Button>
            )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                aria-label="إدارة اليوم — إجراءات إضافية"
                className={cn(
                  toolbarAdminBtn,
                  'border-border/70 bg-background/40 hover:bg-surface-muted/60',
                )}
              >
                <MoreHorizontal />
                إدارة اليوم
                {!publicBookingEnabled && (
                  <span
                    className="size-1.5 rounded-full bg-destructive"
                    title="حجز الموقع متوقف"
                    aria-label="حجز الموقع متوقف"
                  />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                إدارة اليوم
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={publicBookingEnabled}
                disabled={publicBookingToggleLoading}
                onSelect={(e) => {
                  e.preventDefault();
                  onTogglePublicBooking();
                }}
                className="min-h-11 gap-2"
                title={
                  publicBookingEnabled
                    ? 'حجز الموقع مفعّل — يظهر للحلاقين في الموقع'
                    : 'حجز الموقع متوقف — الموقع يخفي الحلاقين ويعرض رسالة الواتساب'
                }
              >
                <Globe className="size-4 shrink-0" aria-hidden />
                {publicBookingEnabled ? 'حجز الموقع مفعّل' : 'حجز الموقع متوقف'}
              </DropdownMenuCheckboxItem>
              {onScheduleControl && (
                <DropdownMenuItem onSelect={onScheduleControl} className="min-h-11 gap-2">
                  <CalendarClock className="size-4 shrink-0" aria-hidden />
                  إدارة مواعيد اليوم
                </DropdownMenuItem>
              )}
              {onTemporaryTransfer && (
                <DropdownMenuItem
                  onSelect={onTemporaryTransfer}
                  className="min-h-11 gap-2"
                  title="نقل موظف ليوم واحد لفرع آخر بدون تعديل الجدول الأسبوعي"
                >
                  <ArrowLeftRight className="size-4 shrink-0" aria-hidden />
                  نقل موظف اليوم
                </DropdownMenuItem>
              )}
              {onAffectedBookings &&
                !(typeof affectedBookingsCount === 'number' && affectedBookingsCount > 0) && (
                  <DropdownMenuItem
                    onSelect={onAffectedBookings}
                    className="min-h-11 gap-2"
                    title="الحجوزات التي تحتاج إجراء بسبب غياب أو تعديل جدول"
                  >
                    <AlertTriangle className="size-4 shrink-0" aria-hidden />
                    حجوزات تحتاج إجراء
                  </DropdownMenuItem>
                )}
              {onSettleExpired && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={onSettleExpired}
                    disabled={loading || settlingExpired}
                    className="min-h-11 gap-2 text-destructive focus:text-destructive"
                  >
                    <AlertTriangle className="size-4 shrink-0" aria-hidden />
                    {settlingExpired ? 'جاري التسوية...' : 'تسوية المنتهية'}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          <EnvironmentControls
            voiceEnabled={voiceEnabled}
            musicExpanded={musicExpanded}
            onToggleVoice={handleToggleVoice}
            onToggleMusic={onToggleMusic}
            className="shrink-0 [&_button]:size-7 [&_button]:min-h-0 [&_button]:min-w-0 [&_button]:rounded-md [&_svg]:size-3"
          />
        </div>
      </div>

      {musicExpanded && (
        <SalonMusicPanel expanded={musicExpanded} onToggleExpand={onToggleMusic} />
      )}
    </section>
  );
}
