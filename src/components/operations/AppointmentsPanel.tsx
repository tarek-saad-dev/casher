'use client';

/**
 * «المواعيد»: one place in Operations for every change to who works when,
 * at every branch the user runs (Gleem and Camp Caesar on one screen).
 * The cashier picks a barber, picks one action, fills one or two times,
 * sees what changes and which bookings it touches, then confirms.
 * Every write goes through /api/operations/appointments (preview → apply),
 * which runs the same engine the booking site uses. Nothing here sends a
 * customer message or writes attendance.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, ArrowRight, CalendarClock, CheckCircle2, Loader2, Store, Undo2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { reasonCodeLabelAr } from '@/lib/availability/workforceUiLabels';
import { parseAppointmentSentence } from '@/lib/appointments/appointmentsSentence';
import type { AppointmentCommand } from '@/lib/appointments/appointmentCommands';
import {
  EMPTY_FORM,
  OUT_REASONS,
  PANEL_ACTIONS,
  affectedKindAr,
  buildBranchCommand,
  buildEmployeeCommand,
  formatWindowsAr,
  isoCairoDate,
  isoDayAr,
  isoTimeAr,
  planLineAr,
  splitDayFormFor,
  toRequestCommand,
  type BranchForm,
  type PanelAction,
  type PanelForm,
  type PanelPlan,
} from '@/lib/appointments/appointmentsPanelModel';

type ApiMember = {
  empId: number;
  empName: string | null;
  plan: PanelPlan | null;
  scheduleSource?: string | null;
  changes: Array<{ changeId: number; kind: string; labelAr: string; affectedCount: number; createdAt: string | null; undoneAt: string | null }>;
};

type TeamMember = ApiMember & { branchId: number; branchName: string };

type BranchDay = {
  branchId: number;
  branchName: string;
  active: boolean;
  team: ApiMember[];
  branchChanges: Array<{ changeId: number; kind: string; undoneAt: string | null }>;
};

type DayResponse = {
  ok: true;
  canManage: boolean;
  activeBranchId: number;
  date: string;
  branches: BranchDay[];
};

export type AppointmentsTransferTarget = {
  empId: number;
  empName: string | null;
  fromBranchId: number;
  fromBranchName: string;
  hoursLabel: string;
};

type Preview = {
  labelAr: string;
  employees: Array<{ empId: number; empName: string | null; before: PanelPlan; after: PanelPlan }>;
  affected: Array<{ kind: string; id: number; code: string | null; empName: string | null; startIso: string; customerName: string | null; inService: boolean }>;
  previewToken: string;
};

type Step =
  | { name: 'team' }
  | { name: 'actions'; member: TeamMember }
  | { name: 'form'; member: TeamMember; action: Exclude<PanelAction, 'transfer'> }
  | { name: 'branch'; branchId: number; branchName: string }
  | { name: 'review'; back: Step; branchId: number; command: AppointmentCommand; preview: Preview }
  | { name: 'done'; markedBookings: number; labelAr: string; branchId: number };

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const r = await fetch('/api/operations/appointments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok || data.ok === false) {
    throw new Error(typeof data.error === 'string' && data.error ? data.error : 'حصلت مشكلة، جرّب تاني');
  }
  return data as T;
}

const reasonAr = (code: string | null) => reasonCodeLabelAr(code);

const timeInput =
  'h-12 text-base font-semibold tabular-nums text-foreground bg-background border-border';

interface Props {
  open: boolean;
  onClose: () => void;
  date: string;
  dateLabel: string;
  /** Opens the transfer dialog for this barber (or with no barber picked). */
  onTransfer: (target: AppointmentsTransferTarget | null) => void;
  /** Opens the bookings that need a decision, at that branch. */
  onOpenAffected: (branchId: number) => void;
  /** Called after every confirmed change, so the board reloads. */
  onChanged: () => void;
}

export function AppointmentsPanel({ open, onClose, date, dateLabel, onTransfer, onOpenAffected, onChanged }: Props) {
  const [day, setDay] = useState<DayResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ name: 'team' });
  const [form, setForm] = useState<PanelForm>(EMPTY_FORM);
  const [branchForm, setBranchForm] = useState<BranchForm>({ closed: false, open: '', close: '', note: '' });
  const [sentence, setSentence] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/operations/appointments?date=${encodeURIComponent(date)}&scope=all`, { cache: 'no-store' });
      const data = (await r.json().catch(() => ({}))) as DayResponse & { error?: string };
      if (!r.ok || !data.ok) throw new Error(data.error || 'مش قادر أجيب مواعيد اليوم');
      setDay(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'مش قادر أجيب مواعيد اليوم');
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    if (!open) return;
    setStep({ name: 'team' });
    void load();
  }, [open, load]);

  const goTo = (s: Step) => {
    setError(null);
    setStep(s);
  };

  const review = async (command: AppointmentCommand, back: Step, branchId: number) => {
    setBusy(true);
    setError(null);
    try {
      const res = await post<{ preview: Preview }>({ action: 'preview', branchId, command: toRequestCommand(command) });
      setStep({ name: 'review', back, branchId, command, preview: res.preview });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'حصلت مشكلة');
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (command: AppointmentCommand, preview: Preview, branchId: number) => {
    setBusy(true);
    setError(null);
    try {
      const res = await post<{ markedBookings: number }>({
        action: 'apply',
        branchId,
        command: toRequestCommand(command),
        previewToken: preview.previewToken,
      });
      setStep({ name: 'done', markedBookings: res.markedBookings ?? 0, labelAr: preview.labelAr, branchId });
      onChanged();
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'حصلت مشكلة');
    } finally {
      setBusy(false);
    }
  };

  const undo = async (changeId: number, branchId: number) => {
    setBusy(true);
    setError(null);
    try {
      await post({ action: 'undo', changeId, branchId });
      onChanged();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'حصلت مشكلة');
    } finally {
      setBusy(false);
    }
  };

  const branches = useMemo(
    () =>
      (day?.branches ?? []).map((b) => ({
        ...b,
        team: [...b.team]
          .map((m): TeamMember => ({ ...m, branchId: b.branchId, branchName: b.branchName }))
          .sort((x, y) => Number(y.plan?.isWorking ?? false) - Number(x.plan?.isWorking ?? false)),
      })),
    [day],
  );
  const team = useMemo(() => branches.flatMap((b) => b.team), [branches]);
  const activeBranch = branches.find((b) => b.active) ?? branches[0] ?? null;
  const multiBranch = branches.length > 1;
  /** Barbers who work at two branches on this date (a split day). */
  const inBoth = useMemo(() => {
    const seen = new Map<number, number>();
    for (const m of team) if (m.plan?.isWorking) seen.set(m.empId, (seen.get(m.empId) ?? 0) + 1);
    return new Set([...seen].filter(([, n]) => n > 1).map(([id]) => id));
  }, [team]);
  const otherBranchName = (branchId: number) => branches.find((b) => b.branchId !== branchId)?.branchName ?? 'فرع تاني';
  const transferTarget = (m: TeamMember): AppointmentsTransferTarget => ({
    empId: m.empId,
    empName: m.empName,
    fromBranchId: m.branchId,
    fromBranchName: m.branchName,
    hoursLabel: planLineAr(m.plan, reasonAr),
  });
  const memberTag = (m: TeamMember): string | null => {
    if (inBoth.has(m.empId)) return 'في الفرعين النهارده';
    if (m.scheduleSource === 'TEMPORARY_TRANSFER') return 'منقول هنا النهارده';
    return null;
  };

  const title =
    step.name === 'actions' || step.name === 'form'
      ? step.member.empName ?? 'الحلاق'
      : step.name === 'branch'
        ? `${step.branchName} في اليوم ده`
        : step.name === 'review'
          ? 'راجع قبل التأكيد'
          : 'المواعيد';

  const backTarget: Step | null =
    step.name === 'actions' || step.name === 'branch'
      ? { name: 'team' }
      : step.name === 'form'
        ? { name: 'actions', member: step.member }
        : step.name === 'review'
          ? step.back
          : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className={cn(
          'gap-3 p-4 sm:p-5 max-h-[92dvh] overflow-y-auto',
          step.name === 'team' && multiBranch ? 'sm:max-w-5xl' : 'sm:max-w-xl',
        )}
        dir="rtl"
      >
        <DialogHeader className="text-start">
          <div className="flex items-center gap-2">
            {backTarget && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="رجوع"
                onClick={() => goTo(backTarget)}
                disabled={busy}
              >
                <ArrowRight />
              </Button>
            )}
            <DialogTitle className="text-lg font-bold text-foreground">{title}</DialogTitle>
          </div>
          <DialogDescription className="text-sm text-muted-foreground">{dateLabel}</DialogDescription>
        </DialogHeader>

        {error && (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
            {error}
          </div>
        )}

        {step.name === 'team' && (
          <div className="flex flex-col gap-2">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const r = parseAppointmentSentence(sentence, team);
                if (!r.ok) {
                  setError(r.errorAr);
                  return;
                }
                setSentence('');
                if (r.kind === 'branch') {
                  if (!activeBranch) return;
                  setBranchForm({ closed: r.closed, open: r.open, close: r.close, note: '' });
                  goTo({ name: 'branch', branchId: activeBranch.branchId, branchName: activeBranch.branchName });
                  return;
                }
                const member = team.find((m) => m.empId === r.empId)!;
                if (r.action === 'transfer') {
                  onTransfer(transferTarget(member));
                  return;
                }
                if (r.action === 'last_day' && !day?.canManage) {
                  setError('آخر يوم للحلاق للمدير بس');
                  return;
                }
                setForm(r.form);
                goTo({ name: 'form', member, action: r.action });
              }}
            >
              <Input
                value={sentence}
                onChange={(e) => setSentence(e.target.value)}
                placeholder="اكتب اللي حصل: كريم هيتأخر لحد 2"
                aria-label="اكتب اللي حصل"
                className="h-12 flex-1 text-base text-foreground placeholder:text-muted-foreground"
              />
              <Button type="submit" className="h-12 px-4 text-base font-bold" disabled={!sentence.trim()}>
                كمّل
              </Button>
            </form>
            {loading && !day && (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> بجيب مواعيد اليوم
              </div>
            )}
            {multiBranch && (
              <Button
                type="button"
                variant="outline"
                className="h-12 justify-start gap-2 text-base font-semibold"
                onClick={() => onTransfer(null)}
              >
                <ArrowLeftRight className="size-4" /> انقل حلاق من فرع لفرع
              </Button>
            )}
            <div className={cn('grid gap-4', multiBranch && 'lg:grid-cols-2')}>
              {branches.map((b) => (
                <section key={b.branchId} aria-label={b.branchName} className="flex flex-col gap-2">
                  {multiBranch && (
                    <h3 className="flex items-center gap-2 pt-1 text-base font-bold text-foreground">
                      <Store className="size-4" /> {b.branchName}
                      <span className="text-sm font-medium text-muted-foreground">
                        {b.team.filter((m) => m.plan?.isWorking && m.plan.windows.length).length} شغالين
                      </span>
                    </h3>
                  )}
                  {b.team.map((m) => {
                    const working = Boolean(m.plan?.isWorking && m.plan.windows.length);
                    const live = m.changes.filter((c) => !c.undoneAt);
                    const tag = memberTag(m);
                    return (
                      <div key={`${b.branchId}-${m.empId}`} className="rounded-xl border border-border bg-card">
                        <div className="flex min-h-14 w-full items-center gap-2 px-3 py-2">
                          <button
                            type="button"
                            onClick={() => goTo({ name: 'actions', member: m })}
                            className="flex min-w-0 flex-1 items-center gap-3 text-start"
                          >
                            <span
                              className={cn('size-2.5 shrink-0 rounded-full', working ? 'bg-emerald-500' : 'bg-muted-foreground/50')}
                              aria-hidden
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-base font-semibold text-foreground">{m.empName ?? `#${m.empId}`}</span>
                              <span className={cn('block text-sm', working ? 'text-foreground/80' : 'text-muted-foreground')}>
                                {!working && live.find((c) => c.kind === 'mark_out')
                                  ? live.find((c) => c.kind === 'mark_out')!.labelAr
                                  : planLineAr(m.plan, reasonAr)}
                              </span>
                              {tag && <span className="mt-0.5 block text-xs font-semibold text-primary">{tag}</span>}
                            </span>
                            <span className="shrink-0 text-sm font-medium text-primary">غيّر</span>
                          </button>
                          {multiBranch && (
                            <button
                              type="button"
                              onClick={() => onTransfer(transferTarget(m))}
                              className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg border border-border px-2.5 text-sm font-semibold text-foreground hover:bg-muted/40"
                              aria-label={`انقل ${m.empName ?? ''} لـ ${otherBranchName(b.branchId)}`}
                            >
                              <ArrowLeftRight className="size-3.5" /> انقل
                            </button>
                          )}
                        </div>
                        {live.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 border-t border-border/60 px-3 py-2">
                            {live.map((c) => (
                              <span
                                key={c.changeId}
                                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground"
                              >
                                {c.labelAr}
                                {day?.canManage && (
                                  <button
                                    type="button"
                                    className="ms-1 inline-flex items-center gap-0.5 text-xs font-semibold text-primary"
                                    onClick={() => void undo(c.changeId, b.branchId)}
                                    disabled={busy}
                                    aria-label={`تراجع عن ${c.labelAr}`}
                                  >
                                    <Undo2 className="size-3" /> تراجع
                                  </button>
                                )}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!b.team.length && (
                    <p className="py-4 text-center text-sm text-muted-foreground">مفيش حلاقين في {multiBranch ? b.branchName : 'الفرع ده'} في اليوم ده</p>
                  )}
                  {day?.canManage ? (
                    <a
                      href={`/admin/branches/${b.branchId}/setup/employees`}
                      className="flex h-12 items-center gap-2 rounded-lg border border-border bg-card px-3 text-base font-medium text-foreground hover:bg-muted/40"
                    >
                      <UserPlus className="size-4" /> حلاق جديد في {multiBranch ? b.branchName : 'الفرع'}
                    </a>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    className="h-12 justify-start gap-2 text-base"
                    onClick={() => goTo({ name: 'branch', branchId: b.branchId, branchName: b.branchName })}
                  >
                    <Store className="size-4" /> {multiBranch ? b.branchName : 'الفرع'} في اليوم ده: مقفول أو ساعات مختلفة
                  </Button>
                </section>
              ))}
            </div>
          </div>
        )}

        {step.name === 'actions' && (
          <div className="flex flex-col gap-3">
            <p className="rounded-lg bg-muted/50 px-3 py-2 text-sm text-foreground">
              {multiBranch ? `في ${step.member.branchName}: ` : 'النهارده: '}
              {planLineAr(step.member.plan, reasonAr)}
            </p>
            <div className="grid grid-cols-2 gap-2">
              {PANEL_ACTIONS.filter((a) => (a.id !== 'last_day' || day?.canManage) && (a.id !== 'split_day' || multiBranch)).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="flex min-h-16 flex-col items-start justify-center rounded-xl border border-border bg-card px-3 py-2 text-start hover:border-primary/50 hover:bg-primary/5"
                  onClick={() => {
                    if (a.id === 'transfer') {
                      onTransfer(transferTarget(step.member));
                      return;
                    }
                    if (a.id === 'split_day') {
                      const other = branches.find((b) => b.branchId !== step.member.branchId);
                      setForm(splitDayFormFor(step.member.plan, other?.branchId ?? 0));
                      goTo({ name: 'form', member: step.member, action: a.id });
                      return;
                    }
                    setForm(EMPTY_FORM);
                    goTo({ name: 'form', member: step.member, action: a.id });
                  }}
                >
                  <span className="text-base font-bold text-foreground">{a.labelAr}</span>
                  <span className="text-xs text-muted-foreground">{a.hintAr}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {step.name === 'form' && (
          <ActionForm
            action={step.action}
            homeName={step.member.branchName}
            others={branches.filter((b) => b.branchId !== step.member.branchId).map((b) => ({ branchId: b.branchId, branchName: b.branchName }))}
            date={date}
            form={form}
            setForm={setForm}
            busy={busy}
            onSubmit={() => {
              const built = buildEmployeeCommand(step.action, step.member.empId, date, form);
              if (!built.ok) {
                setError(built.errorAr);
                return;
              }
              void review(built.command, step, step.member.branchId);
            }}
          />
        )}

        {step.name === 'branch' && (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-2">
              {[
                { closed: true, label: 'مقفول اليوم كله' },
                { closed: false, label: 'ساعات مختلفة' },
              ].map((o) => (
                <button
                  key={String(o.closed)}
                  type="button"
                  aria-pressed={branchForm.closed === o.closed}
                  onClick={() => setBranchForm((f) => ({ ...f, closed: o.closed }))}
                  className={cn(
                    'min-h-12 rounded-xl border px-3 text-base font-semibold',
                    branchForm.closed === o.closed
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-card text-foreground',
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {!branchForm.closed && (
              <div className="grid grid-cols-2 gap-2">
                <TimeField label="هيفتح" value={branchForm.open} onChange={(v) => setBranchForm((f) => ({ ...f, open: v }))} />
                <TimeField label="هيقفل" value={branchForm.close} onChange={(v) => setBranchForm((f) => ({ ...f, close: v }))} />
              </div>
            )}
            <NoteField value={branchForm.note} onChange={(v) => setBranchForm((f) => ({ ...f, note: v }))} />
            <Button
              type="button"
              className="h-12 text-base font-bold"
              disabled={busy}
              onClick={() => {
                const built = buildBranchCommand(date, branchForm);
                if (!built.ok) {
                  setError(built.errorAr);
                  return;
                }
                void review(built.command, step, step.branchId);
              }}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : null} شوف هيغيّر إيه
            </Button>
          </div>
        )}

        {step.name === 'review' && (
          <div className="flex flex-col gap-3">
            <p className="text-base font-semibold text-foreground">{step.preview.labelAr}</p>
            <div className="flex max-h-56 flex-col gap-2 overflow-y-auto">
              {step.preview.employees
                .filter((e) => planLineAr(e.before, reasonAr) !== planLineAr(e.after, reasonAr))
                .map((e) => (
                  <div key={e.empId} className="rounded-lg border border-border px-3 py-2">
                    <p className="text-sm font-semibold text-foreground">{e.empName ?? `#${e.empId}`}</p>
                    <p className="text-sm text-muted-foreground line-through decoration-muted-foreground/60">
                      {planLineAr(e.before, reasonAr)}
                    </p>
                    <p className="text-sm font-semibold text-foreground">{planLineAr(e.after, reasonAr)}</p>
                  </div>
                ))}
              {step.preview.employees.every((e) => planLineAr(e.before, reasonAr) === planLineAr(e.after, reasonAr)) && (
                <p className="rounded-lg border border-border px-3 py-2 text-sm text-foreground">
                  المواعيد مش هتتغير. {step.preview.employees[0] ? formatWindowsAr(step.preview.employees[0].after.windows) : ''}
                </p>
              )}
            </div>

            {step.preview.affected.length > 0 ? (
              <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2">
                <p className="flex items-center gap-1.5 text-sm font-bold text-foreground">
                  <AlertTriangle className="size-4 text-amber-600" />
                  {step.preview.affected.length === 1 ? 'في حجز واحد هيتأثر' : `في ${step.preview.affected.length} حجوزات هتتأثر`}
                </p>
                <ul className="mt-1 flex flex-col gap-0.5 text-sm text-foreground">
                  {step.preview.affected.slice(0, 6).map((a) => (
                    <li key={`${a.kind}-${a.id}`}>
                      {isoCairoDate(a.startIso) !== date ? `${isoDayAr(a.startIso)} ` : ''}
                      {isoTimeAr(a.startIso)} · {a.customerName ?? affectedKindAr(a.kind)}
                      {a.empName ? ` · مع ${a.empName}` : ''}
                      {a.inService ? ' · في الكرسي دلوقتي' : ''}
                    </li>
                  ))}
                  {step.preview.affected.length > 6 && <li>و {step.preview.affected.length - 6} كمان</li>}
                </ul>
                <p className="mt-1 text-xs text-foreground/80">
                  الحجوزات دي هتظهر في «حجوزات تحتاج إجراء» علشان تنقلها أو تكلم العميل. مفيش رسالة هتتبعت لوحدها.
                </p>
              </div>
            ) : (
              <p className="flex items-center gap-1.5 text-sm text-foreground">
                <CheckCircle2 className="size-4 text-emerald-600" /> مفيش حجوزات هتتأثر
              </p>
            )}

            <Button
              type="button"
              className="h-12 text-base font-bold"
              disabled={busy}
              onClick={() => void confirm(step.command, step.preview, step.branchId)}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : null} أكّد
            </Button>
          </div>
        )}

        {step.name === 'done' && (
          <div className="flex flex-col items-center gap-3 py-4 text-center">
            <CheckCircle2 className="size-10 text-emerald-600" />
            <p className="text-base font-bold text-foreground">اتسجل: {step.labelAr}</p>
            {step.markedBookings > 0 && (
              <Button
                type="button"
                variant="outline"
                className="h-11 gap-2 border-amber-500/60 text-foreground"
                onClick={() => {
                  onClose();
                  onOpenAffected(step.branchId);
                }}
              >
                <AlertTriangle className="size-4 text-amber-600" />
                {step.markedBookings === 1 ? 'افتح الحجز اللي محتاج إجراء' : `افتح الـ ${step.markedBookings} حجوزات اللي محتاجة إجراء`}
              </Button>
            )}
            <Button type="button" variant="ghost" className="h-11" onClick={() => goTo({ name: 'team' })}>
              <CalendarClock className="size-4" /> رجوع للفريق
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium text-foreground">{label}</span>
      <Input type="time" step={900} value={value} onChange={(e) => onChange(e.target.value)} className={timeInput} dir="ltr" />
    </label>
  );
}

function NoteField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium text-foreground">ملاحظة (اختياري)</span>
      <Input value={value} maxLength={300} onChange={(e) => onChange(e.target.value)} className="h-11 text-foreground" />
    </label>
  );
}

function ActionForm({
  action,
  homeName,
  others,
  date,
  form,
  setForm,
  busy,
  onSubmit,
}: {
  action: Exclude<PanelAction, 'transfer'>;
  homeName: string;
  others: Array<{ branchId: number; branchName: string }>;
  date: string;
  form: PanelForm;
  setForm: (f: (prev: PanelForm) => PanelForm) => void;
  busy: boolean;
  onSubmit: () => void;
}) {
  const set = (patch: Partial<PanelForm>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <div className="flex flex-col gap-3">
      {action === 'mark_out' && (
        <>
          <p className="text-sm text-foreground">السبب بيتسجل بس. مفيش خصم من المرتب.</p>
          <div className="grid grid-cols-3 gap-2">
            {OUT_REASONS.map((r) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={form.reason === r.id}
                onClick={() => set({ reason: r.id })}
                className={cn(
                  'min-h-12 rounded-xl border text-base font-semibold',
                  form.reason === r.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground',
                )}
              >
                {r.labelAr}
              </button>
            ))}
          </div>
        </>
      )}

      {action === 'last_day' && (
        <>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium text-foreground">آخر يوم شغل</span>
            <Input
              type="date"
              value={form.day || date}
              onChange={(e) => set({ day: e.target.value })}
              className={timeInput}
              dir="ltr"
            />
          </label>
          <p className="text-sm text-foreground">
            بعد اليوم ده مش هيظهر في الحجز في أي فرع، وأي حجز ليه بعده هيتعرض عليك قبل التأكيد. بيانات الموظف ومرتبه بتفضل زي ما هي عند الـ HR.
          </p>
        </>
      )}

      {action === 'split_day' && (
        <>
          {others.length > 1 && (
            <div className="grid grid-cols-2 gap-2">
              {others.map((o) => (
                <button
                  key={o.branchId}
                  type="button"
                  aria-pressed={form.toBranchId === o.branchId}
                  onClick={() => set({ toBranchId: o.branchId })}
                  className={cn(
                    'min-h-12 rounded-xl border px-2 text-base font-semibold',
                    form.toBranchId === o.branchId ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground',
                  )}
                >
                  {o.branchName}
                </button>
              ))}
            </div>
          )}
          <p className="text-sm font-semibold text-foreground">يومه في {homeName}</p>
          <div className="grid grid-cols-2 gap-2">
            <TimeField label="من" value={form.start} onChange={(v) => set({ start: v })} />
            <TimeField label="لحد" value={form.end} onChange={(v) => set({ end: v })} />
          </div>
          <p className="text-sm font-semibold text-foreground">
            في {others.find((o) => o.branchId === form.toBranchId)?.branchName ?? 'الفرع التاني'}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <TimeField label="من" value={form.awayStart} onChange={(v) => set({ awayStart: v })} />
            <TimeField label="لحد" value={form.awayEnd} onChange={(v) => set({ awayEnd: v })} />
          </div>
          <p className="text-sm text-foreground">
            مثال: في {homeName} من 1 م لحد 2 ص، وفي الفرع التاني من 4 م لحد 12 ص. بيرجع {homeName} بعدها، والحجز في الفرعين بيمشي على الساعات دي، مع وقت للمشوار.
          </p>
        </>
      )}

      {action === 'late_start' && <TimeField label="هيبدأ الساعة" value={form.start} onChange={(v) => set({ start: v })} />}
      {action === 'early_leave' && <TimeField label="هيمشي الساعة" value={form.end} onChange={(v) => set({ end: v })} />}

      {action === 'extra_work' && (
        <div className="grid grid-cols-2 gap-2">
          {[
            { own: true, label: 'بمواعيده العادية' },
            { own: false, label: 'ساعات أحددها' },
          ].map((o) => (
            <button
              key={String(o.own)}
              type="button"
              aria-pressed={form.useOwnHours === o.own}
              onClick={() => set({ useOwnHours: o.own })}
              className={cn(
                'min-h-12 rounded-xl border px-2 text-base font-semibold',
                form.useOwnHours === o.own ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground',
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}

      {(action === 'block_time' || action === 'set_day_hours' || (action === 'extra_work' && !form.useOwnHours)) && (
        <div className="grid grid-cols-2 gap-2">
          <TimeField label="من" value={form.start} onChange={(v) => set({ start: v })} />
          <TimeField label="لحد" value={form.end} onChange={(v) => set({ end: v })} />
        </div>
      )}

      <NoteField value={form.note} onChange={(v) => set({ note: v })} />

      <Button type="button" className="h-12 text-base font-bold" disabled={busy} onClick={onSubmit}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null} شوف هيغيّر إيه
      </Button>
    </div>
  );
}
