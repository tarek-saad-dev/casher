'use client';

/**
 * The cashier assistant panel.
 *
 * A small chat surface inside the POS screen. It sends the cashier's question to
 * `/api/agent/assistant/turn`, which runs the model and the read tools as this signed-in user, and
 * renders the answer, the tools that were used, and an Arabic line whenever something was refused.
 *
 * The launcher is always rendered. An earlier version hid it until a status request came back
 * `available: true`, and a single failed request (a deploy rebuilding the app, a cold start, a
 * dropped connection) made the assistant vanish from the screen with no explanation. Now the status
 * request only decides what the panel *says*: if the server reports the assistant is off or the
 * session is gone, the panel opens and says so, and the send path reports the same thing if the
 * status request itself never answered.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Send, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { assistantNotice, assistantReasonNotice, type AssistantNotice } from './assistantMessages';

type ToolUse = { name: string; ok: boolean; status: number; durationMs: number; code: string | null };

type AssistantReply = {
  ok: boolean;
  answer?: string;
  toolsUsed?: ToolUse[];
  refused?: boolean;
  refusalCodes?: string[];
  reason?: 'answered' | 'rounds_exceeded' | 'no_answer';
  code?: string;
  message?: string;
};

type StatusReply = { available?: boolean; reason?: string };

type ChatMessage =
  | { id: string; role: 'user'; text: string }
  | {
      id: string;
      role: 'assistant';
      text: string;
      tools: ToolUse[];
      notice: AssistantNotice | null;
    };

let counter = 0;
const nextId = () => `m${(counter += 1)}`;

/** Arabic for the three reasons the status route can give, plus "no answer yet". */
function statusNotice(reason: string | undefined): AssistantNotice | null {
  switch (reason) {
    case 'flag_off':
      return { title: 'المساعد متوقف حاليًا', detail: 'الميزة غير مفعّلة على هذا الخادم الآن.' };
    case 'no_session':
      return { title: 'انتهت الجلسة', detail: 'سجّل الدخول من جديد ثم افتح المساعد.' };
    case 'no_tools':
      return { title: 'لا توجد أدوات متاحة', detail: 'لم تُفعَّل أي أداة قراءة لحسابك بعد.' };
    default:
      return null;
  }
}

export default function CashierAssistantPanel() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [unavailable, setUnavailable] = useState<AssistantNotice | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;

    // One check, retried a few times. A failure is not "unavailable": it just means we do not know,
    // and the send path will report the truth.
    const checkAvailability = async (): Promise<void> => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (cancelled) return;
        try {
          const response = await fetch('/api/agent/assistant/status', { cache: 'no-store' });
          if (response.ok) {
            const data = (await response.json()) as StatusReply;
            if (!cancelled) {
              setUnavailable(data.available === false ? statusNotice(data.reason) : null);
            }
            return;
          }
        } catch {
          // fall through to the retry
        }
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    };

    void checkAvailability();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkAvailability();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, busy]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (text === '' || busy) return;
    setDraft('');
    setBusy(true);
    setMessages((current) => [...current, { id: nextId(), role: 'user', text }]);

    try {
      const response = await fetch('/api/agent/assistant/turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, screen: '/income/pos' }),
      });
      const data = (await response.json()) as AssistantReply;
      // A tool that failed with 400 means the request was missing something (a date, an id), not
      // that the system broke. Say so, instead of showing the generic read failure.
      const rejectedForInput = (data.toolsUsed ?? []).some((tool) => !tool.ok && tool.status === 400);
      const notice = data.ok
        ? assistantReasonNotice(data.reason ?? 'answered') ??
          (data.refused
            ? assistantNotice(rejectedForInput ? 'INVALID_INPUT' : (data.refusalCodes?.[0] ?? null))
            : null)
        : assistantNotice(data.code ?? null);
      setMessages((current) => [
        ...current,
        {
          id: nextId(),
          role: 'assistant',
          text: data.ok ? (data.answer ?? '').trim() : '',
          tools: data.toolsUsed ?? [],
          notice,
        },
      ]);
    } catch {
      setMessages((current) => [
        ...current,
        { id: nextId(), role: 'assistant', text: '', tools: [], notice: assistantNotice('ROUTE_ERROR') },
      ]);
    } finally {
      setBusy(false);
    }
  }, [busy, draft]);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed bottom-24 left-4 z-40 flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-sm font-medium shadow-lg transition hover:bg-accent"
        dir="rtl"
      >
        <Sparkles className="h-4 w-4" />
        مساعد الكاشير
      </button>
    );
  }

  return (
    <div
      dir="rtl"
      className="fixed bottom-24 left-4 z-40 flex h-[520px] w-[360px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4" />
          <div className="text-sm font-semibold">مساعد الكاشير</div>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-md p-1 text-muted-foreground hover:bg-accent"
          aria-label="إغلاق"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-3 py-3">
        {unavailable && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div>
              <div className="font-semibold">{unavailable.title}</div>
              <div className="leading-relaxed">{unavailable.detail}</div>
            </div>
          </div>
        )}

        {messages.length === 0 && !unavailable && (
          <div className="rounded-xl bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
            اسأل عن حضور اليوم، مبيعات الفرع، أو حركة الخزنة. المساعد يقرأ فقط، ولا يعدّل أي بيانات.
          </div>
        )}

        {messages.map((message) =>
          message.role === 'user' ? (
            <div key={message.id} className="flex justify-start">
              <div className="max-w-[85%] rounded-2xl bg-primary px-3 py-2 text-sm text-primary-foreground">
                {message.text}
              </div>
            </div>
          ) : (
            <div key={message.id} className="flex justify-end">
              <div className="max-w-[90%] space-y-2">
                {message.text !== '' && (
                  <div className="whitespace-pre-wrap rounded-2xl bg-muted px-3 py-2 text-sm leading-relaxed">
                    {message.text}
                  </div>
                )}
                {message.notice && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <div>
                      <div className="font-semibold">{message.notice.title}</div>
                      <div className="leading-relaxed">{message.notice.detail}</div>
                    </div>
                  </div>
                )}
                {message.tools.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {message.tools.map((tool, index) => (
                      <span
                        key={`${message.id}-${tool.name}-${index}`}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]',
                          tool.ok
                            ? 'border-emerald-300/60 bg-emerald-50 text-emerald-800'
                            : 'border-rose-300/60 bg-rose-50 text-rose-800',
                        )}
                        title={tool.code ?? undefined}
                      >
                        {tool.ok ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {tool.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ),
        )}

        {busy && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            جاري القراءة من الأدوات…
          </div>
        )}
      </div>

      <form
        className="flex items-center gap-2 border-t border-border px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="اكتب سؤالك…"
          disabled={busy}
          className="h-9 text-sm"
        />
        <Button type="submit" size="icon" disabled={busy || draft.trim() === ''} aria-label="إرسال">
          <Send className="h-4 w-4" />
        </Button>
      </form>
    </div>
  );
}
