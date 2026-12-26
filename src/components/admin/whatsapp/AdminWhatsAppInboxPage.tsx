'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ownershipLabel, type InboxFilter, type InboxListItem } from '@/modules/messaging/handoff/domain/inboxRanking';

type InboxMessage = {
  messageId: number | string;
  direction: 'inbound' | 'outbound';
  origin: string;
  actorName?: string | null;
  actorUserId?: string | null;
  text: string | null;
  occurredAt: string;
  deliveryStatus: string | null;
  createdAtUtc?: string | null;
};

type MessageCursor = {
  beforeAt: string | null;
  beforeCreatedAt: string | null;
  beforeMessageId: string;
};

type ConversationDetail = InboxListItem & {
  messages: InboxMessage[];
  humanLeaseUntil: string | null;
  ownershipLabel?: string;
  erpClientId?: number | null;
  pageInfo?: {
    hasMore: boolean;
    nextCursor: MessageCursor | null;
  };
};

const FILTERS: Array<{ id: InboxFilter; label: string }> = [
  { id: 'all', label: 'الكل' },
  { id: 'needs_takeover', label: 'محتاج استلام' },
  { id: 'human', label: 'مع موظف' },
  { id: 'bot', label: 'مع البوت' },
  { id: 'unread', label: 'محتاجة رد' },
];

const NEAR_BOTTOM_PX = 96;

function formatListTime(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (
      d.getFullYear() === yesterday.getFullYear() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getDate() === yesterday.getDate()
    ) {
      return 'أمس';
    }
    return d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' });
  } catch {
    return iso;
  }
}

function formatBubbleTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString('ar-EG-u-nu-latn', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function bubbleMeta(message: InboxMessage): string | null {
  if (message.origin === 'CUSTOMER') return null;
  if (message.origin === 'AI' || message.origin === 'BOT') return '🤖 AI';
  if (message.origin === 'HUMAN' || message.origin === 'HUMAN_ERP') {
    return `👤 ${message.actorName?.trim() || 'موظف'}`;
  }
  if (message.origin === 'HUMAN_WHATSAPP') return '👤 موظف واتساب';
  if (message.origin === 'SYSTEM' || message.origin === 'HANDOFF_ACK') return '⚙ النظام';
  if (message.direction === 'outbound') return 'رسالة صادرة قديمة';
  return null;
}

function dayLabel(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return 'اليوم';
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'أمس';
    return d.toLocaleDateString('ar-EG-u-nu-latn', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    });
  } catch {
    return iso;
  }
}

function dayKey(iso: string): string {
  try {
    return new Date(iso).toISOString().slice(0, 10);
  } catch {
    return iso.slice(0, 10);
  }
}

function initials(name: string | null, phone: string): string {
  const source = (name || phone || '?').trim();
  if (!source) return '?';
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  return source.slice(0, 2).toUpperCase();
}

function modeDotClass(mode: InboxListItem['mode']): string {
  if (mode === 'HUMAN_REQUESTED') return 'bg-warning';
  if (mode === 'HUMAN') return 'bg-success';
  return 'bg-muted-foreground';
}

function isNearBottom(pane: HTMLElement): boolean {
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight <= NEAR_BOTTOM_PX;
}

export default function AdminWhatsAppInboxPage() {
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<InboxListItem[]>([]);
  const [selectedId, setSelectedId] = useState<number | string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [draft, setDraft] = useState('');
  const [loadingList, setLoadingList] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [showNewBelow, setShowNewBelow] = useState(false);

  const messagesPaneRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const selectedIdRef = useRef<number | string | null>(null);
  const lastMessageIdRef = useRef<number | string | undefined>(undefined);
  const messageCountRef = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  selectedIdRef.current = selectedId;

  useEffect(() => {
    const t = window.setTimeout(() => setQ(searchInput), 280);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  /** Only scroll the messages pane — never scrollIntoView (that scrolls `<main>`). */
  const scrollMessagesToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const pane = messagesPaneRef.current;
    if (!pane) return;
    if (behavior === 'smooth' && typeof pane.scrollTo === 'function') {
      pane.scrollTo({ top: pane.scrollHeight, behavior: 'smooth' });
    } else {
      pane.scrollTop = pane.scrollHeight;
    }
    stickToBottomRef.current = true;
    setShowNewBelow(false);
  }, []);

  const onMessagesScroll = useCallback(() => {
    const pane = messagesPaneRef.current;
    if (!pane) return;
    const near = isNearBottom(pane);
    stickToBottomRef.current = near;
    if (near) setShowNewBelow(false);
  }, []);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    try {
      const params = new URLSearchParams({ filter, q, limit: '100' });
      const res = await fetch(`/api/admin/whatsapp/inbox?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تحميل المحادثات');
      setItems(data.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingList(false);
    }
  }, [filter, q]);

  const loadDetail = useCallback(async (id: number | string, afterMessageId?: number | string) => {
    const params = afterMessageId ? `?afterMessageId=${afterMessageId}` : '';
    const res = await fetch(`/api/admin/whatsapp/inbox/${id}${params}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'فشل تحميل المحادثة');
    if (selectedIdRef.current !== id) return;

    const conversation = data.conversation as ConversationDetail;

    setDetail((prev) => {
      if (afterMessageId && prev?.conversationId === id) {
        const known = new Set(prev.messages.map((m) => m.messageId));
        const merged = [
          ...prev.messages,
          ...conversation.messages.filter((m) => !known.has(m.messageId)),
        ];
        const lastMerged = merged[merged.length - 1]?.messageId;
        if (lastMerged != null) lastMessageIdRef.current = lastMerged;
        return {
          ...conversation,
          pageInfo: prev.pageInfo,
          messages: merged,
        };
      }
      const last = conversation.messages[conversation.messages.length - 1]?.messageId;
      if (last != null) lastMessageIdRef.current = last;
      return conversation;
    });

    void fetch(`/api/admin/whatsapp/inbox/${id}/read`, { method: 'POST' });
  }, []);

  const loadOlderMessages = useCallback(async () => {
    if (!detail?.pageInfo?.hasMore || !detail.pageInfo.nextCursor || loadingOlder) return;
    const pane = messagesPaneRef.current;
    const previousHeight = pane?.scrollHeight ?? 0;
    setLoadingOlder(true);
    try {
      const cursor = detail.pageInfo.nextCursor;
      if (!cursor.beforeAt || !cursor.beforeCreatedAt) return;
      const params = new URLSearchParams({
        beforeAt: cursor.beforeAt,
        beforeCreatedAt: cursor.beforeCreatedAt,
        beforeMessageId: cursor.beforeMessageId,
      });
      const res = await fetch(
        `/api/admin/whatsapp/inbox/${detail.conversationId}?${params.toString()}`,
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل تحميل الرسائل الأقدم');
      const older = data.conversation as ConversationDetail;
      setDetail((prev) => {
        if (!prev || prev.conversationId !== older.conversationId) return prev;
        const known = new Set(prev.messages.map((m) => m.messageId));
        return {
          ...prev,
          ...older,
          messages: [
            ...older.messages.filter((m) => !known.has(m.messageId)),
            ...prev.messages,
          ],
        };
      });
      requestAnimationFrame(() => {
        if (!pane) return;
        pane.scrollTop = pane.scrollHeight - previousHeight;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingOlder(false);
    }
  }, [detail, loadingOlder]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void loadList();
      const id = selectedIdRef.current;
      if (id != null) {
        void loadDetail(id, lastMessageIdRef.current);
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [loadList, loadDetail]);

  // Keep latest in view when pinned; otherwise surface "رسائل جديدة" without yanking scroll.
  useEffect(() => {
    if (!detail || detail.conversationId !== selectedId) return;

    const len = detail.messages.length;
    const prevLen = messageCountRef.current;
    const grew = len > prevLen;
    messageCountRef.current = len;

    if (len === 0) return;

    if (stickToBottomRef.current) {
      const behavior: ScrollBehavior = grew && prevLen > 0 ? 'smooth' : 'auto';
      // Double rAF: layout paints message nodes before we read scrollHeight.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => scrollMessagesToBottom(behavior));
      });
      return;
    }

    if (grew && prevLen > 0) {
      setShowNewBelow(true);
    }
  }, [detail?.messages.length, detail?.conversationId, selectedId, scrollMessagesToBottom]);

  const openConversation = async (id: number | string) => {
    if (id === selectedId && detail?.conversationId === id) return;

    setSelectedId(id);
    setConfirmReturn(false);
    setError(null);
    setDraft('');
    setDetail(null);
    setLoadingDetail(true);
    setShowNewBelow(false);
    stickToBottomRef.current = true;
    lastMessageIdRef.current = undefined;
    messageCountRef.current = 0;

    try {
      await loadDetail(id);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => scrollMessagesToBottom('auto'));
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDetail(false);
      // Opening a conversation should not automatically summon the mobile keyboard.
      if (window.matchMedia("(pointer: fine)").matches) composerRef.current?.focus();
    }
  };

  const closeConversation = () => {
    setSelectedId(null);
    setDetail(null);
    setConfirmReturn(false);
    setDraft('');
    setShowNewBelow(false);
    lastMessageIdRef.current = undefined;
    messageCountRef.current = 0;
  };

  const takeover = async () => {
    if (!selectedId) return;
    setError(null);
    const res = await fetch(`/api/admin/whatsapp/inbox/${selectedId}/takeover`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'تعذر الاستلام');
      await loadDetail(selectedId);
      await loadList();
      return;
    }
    await loadDetail(selectedId);
    await loadList();
    composerRef.current?.focus();
  };

  const returnToBot = async () => {
    if (!selectedId) return;
    if (!confirmReturn) {
      setConfirmReturn(true);
      return;
    }
    setConfirmReturn(false);
    setError(null);
    const res = await fetch(`/api/admin/whatsapp/inbox/${selectedId}/return`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'تعذر الإرجاع');
      return;
    }
    await loadDetail(selectedId);
    await loadList();
  };

  const send = async () => {
    if (!selectedId || !draft.trim() || sending) return;
    setSending(true);
    setError(null);
    stickToBottomRef.current = true;
    setShowNewBelow(false);
    try {
      const res = await fetch(`/api/admin/whatsapp/inbox/${selectedId}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: draft }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل الإرسال');
      setDraft('');
      await loadDetail(selectedId);
      await loadList();
      requestAnimationFrame(() => {
        requestAnimationFrame(() => scrollMessagesToBottom('smooth'));
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
      composerRef.current?.focus();
    }
  };

  const composerEnabled = detail?.mode === 'HUMAN';
  const needsTakeover = detail?.mode === 'BOT' || detail?.mode === 'HUMAN_REQUESTED';

  const headerLabel = useMemo(() => {
    if (!detail) return '';
    return detail.ownershipLabel || ownershipLabel(detail);
  }, [detail]);

  const selectedListItem = useMemo(
    () => items.find((i) => i.conversationId === selectedId) ?? null,
    [items, selectedId],
  );

  const chatTitle =
    detail?.displayName ||
    detail?.phone ||
    selectedListItem?.displayName ||
    selectedListItem?.phone ||
    '';

  const chatPhone = detail?.phone || selectedListItem?.phone || '';
  const chatOpen = selectedId != null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground" dir="rtl">
      <div className={`shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-3 py-2 sm:px-4 ${chatOpen ? 'hidden lg:flex' : 'flex'}`}>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold sm:text-base">صندوق وارد واتساب</h1>
          <p className="hidden truncate text-[11px] text-muted-foreground sm:block">
            استلام والرد كاستقبال — زي واتساب
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Link
            href="/admin/whatsapp"
            aria-label="إعدادات واتساب"
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
          >
            <ArrowRight className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">إعدادات</span>
          </Link>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-11 w-11 lg:h-8 lg:w-8 p-0 text-foreground hover:bg-foreground/5"
            onClick={() => void loadList()}
            aria-label="تحديث"
          >
            <RefreshCw className={`h-4 w-4 ${loadingList ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {error ? (
        <div className="shrink-0 border-b border-destructive/30 bg-destructive-soft px-3 py-2 text-sm text-destructive">
          {error}
          <button
            type="button"
            className="ms-2 underline"
            onClick={() => setError(null)}
          >
            إخفاء
          </button>
        </div>
      ) : null}

      {/* Two independent columns (RTL: aside = right). Never let this row grow the page. */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* RIGHT — conversation sidebar */}
        <aside
          className={`flex h-full min-h-0 w-full shrink-0 flex-col overflow-hidden border-border bg-card lg:w-[380px] lg:border-e ${
            chatOpen ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="shrink-0 space-y-2 border-b border-border px-3 py-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                aria-label="بحث بالاسم أو الهاتف"
                placeholder="بحث بالاسم أو الهاتف"
                className="min-h-11 w-full rounded-lg border-0 border border-border bg-surface-muted py-2 pe-3 ps-9 text-base lg:text-sm text-foreground placeholder:text-foreground/60 outline-none ring-0 focus:ring-1 focus:ring-success/60"
              />
            </div>
            <div className="flex gap-1 overflow-x-auto pb-0.5 scrollbar-none">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  aria-pressed={filter === f.id}
                  className={`min-h-10 shrink-0 rounded-full px-3 py-1 text-xs transition-colors ${
                    filter === f.id
                      ? 'bg-success font-semibold text-success-foreground'
                      : 'bg-muted text-foreground/75 hover:text-foreground'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-luxury-v">
            {items.map((item) => {
              const active = item.conversationId === selectedId;
              const urgent = item.mode === 'HUMAN_REQUESTED';
              return (
                <button
                  key={item.conversationId}
                  type="button"
                  onClick={() => void openConversation(item.conversationId)}
                  className={`flex w-full items-center gap-3 border-b border-border px-3 py-3 text-right transition-colors ${
                    active
                      ? 'bg-muted'
                      : urgent
                        ? 'bg-warning-soft hover:bg-warning/20'
                        : 'hover:bg-foreground/3'
                  }`}
                >
                  <div className="relative shrink-0">
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-foreground">
                      {initials(item.displayName, item.phone)}
                    </div>
                    <span
                      className={`absolute bottom-0 end-0 h-2.5 w-2.5 rounded-full border-2 border-card ${modeDotClass(item.mode)}`}
                      title={ownershipLabel(item)}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-medium text-foreground">
                          {item.displayName || item.phone}
                        </p>
                        {item.displayName ? (
                          <p dir="ltr" className="truncate text-[10px] text-muted-foreground">
                            {item.phone}
                          </p>
                        ) : null}
                      </div>
                      <span
                        className={`shrink-0 text-[11px] ${
                          item.unreadCount > 0 ? 'text-success' : 'text-muted-foreground'
                        }`}
                      >
                        {formatListTime(item.lastMessageAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <p className="truncate text-[13px] text-muted-foreground">
                        {item.lastMessagePreview || '—'}
                      </p>
                      {item.unreadCount > 0 ? (
                        <span className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-success px-1.5 text-[11px] font-semibold text-success-foreground">
                          {item.unreadCount > 99 ? '99+' : item.unreadCount}
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {ownershipLabel(item)}
                    </p>
                  </div>
                </button>
              );
            })}
            {items.length === 0 && !loadingList ? (
              <div className="flex flex-col items-center gap-2 px-6 py-16 text-center text-muted-foreground">
                <MessageCircle className="h-10 w-10 opacity-40" />
                <p className="text-sm">لا توجد محادثات</p>
              </div>
            ) : null}
            {loadingList && items.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">جاري التحميل…</p>
            ) : null}
          </div>
        </aside>

        {/* LEFT / main — selected chat (independent scroll) */}
        <section
          className={`flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background ${
            chatOpen ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {!chatOpen ? (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 border-s border-border bg-muted px-6 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-card">
                <MessageCircle className="h-8 w-8 text-muted-foreground" />
              </div>
              <p className="text-lg font-medium text-foreground">صندوق واتساب</p>
              <p className="max-w-sm text-sm text-muted-foreground">
                اختر محادثة من القائمة عشان تفتح الشات. السكرول والقائمة مستقلين زي واتساب.
              </p>
            </div>
          ) : (
            <>
              <header className="flex shrink-0 items-center gap-2 border-b border-border bg-card px-2 py-2 sm:gap-3 sm:px-4">
                <button
                  type="button"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-foreground hover:bg-foreground/5 lg:hidden"
                  onClick={closeConversation}
                  aria-label="رجوع للقائمة"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-semibold text-brand-foreground">
                  {initials(
                    detail?.displayName ?? selectedListItem?.displayName ?? null,
                    chatPhone,
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-[15px] font-semibold leading-tight">
                    {chatTitle || '…'}
                  </h2>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    <span dir="ltr">{chatPhone}</span>
                    {detail ? (
                      <span className="rounded-full bg-foreground/5 px-2 py-0.5">
                        {headerLabel || 'الـ AI'}
                      </span>
                    ) : null}
                    {loadingDetail && !detail ? <span>جاري التحميل…</span> : null}
                  </div>
                </div>
                <div className="flex max-w-[42%] shrink-0 flex-wrap items-center justify-end gap-1.5 lg:max-w-none">
                  {detail && needsTakeover ? (
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-10 lg:h-8 bg-success text-xs hover:bg-success/90"
                      onClick={() => void takeover()}
                    >
                      استلام
                    </Button>
                  ) : null}
                  {detail && (detail.mode === 'HUMAN' || detail.mode === 'HUMAN_REQUESTED') ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void returnToBot()}
                      className={`min-h-10 lg:h-8 border-border bg-transparent text-xs hover:bg-foreground/5 ${
                        confirmReturn ? 'border-warning text-warning' : 'text-foreground'
                      }`}
                    >
                      {confirmReturn ? 'تأكيد الإرجاع' : 'إرجاع للبوت'}
                    </Button>
                  ) : null}
                </div>
              </header>

              {detail?.mode === 'HUMAN_REQUESTED' ? (
                <div className="shrink-0 border-b border-warning/20 bg-warning-soft px-4 py-2 text-center text-xs text-warning">
                  محتاج استلام — العميل طلب الاستقبال
                </div>
              ) : null}

              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                <div
                  ref={messagesPaneRef}
                  onScroll={onMessagesScroll}
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-8 scrollbar-luxury-v"
                  style={{
                    minHeight: 0,
                    overflowY: 'auto',
                    overscrollBehavior: 'contain',
                    backgroundImage:
                      'radial-gradient(circle at 20% 20%, color-mix(in srgb, var(--foreground) 3%, transparent) 0, transparent 40%), radial-gradient(circle at 80% 60%, color-mix(in srgb, var(--foreground) 2%, transparent) 0, transparent 35%)',
                  }}
                >
                  {loadingDetail && !detail ? (
                    <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                      جاري فتح المحادثة…
                    </div>
                  ) : null}

                  {detail ? (
                    <div className="mx-auto flex max-w-3xl flex-col gap-1.5" dir="ltr">
                      {detail.pageInfo?.hasMore ? (
                        <div className="mb-2 flex justify-center">
                          <button
                            type="button"
                            disabled={loadingOlder}
                            onClick={() => void loadOlderMessages()}
                            className="rounded-full bg-card px-3 py-1.5 text-[11px] font-medium text-foreground ring-1 ring-border hover:bg-muted disabled:opacity-50"
                          >
                            {loadingOlder ? 'جاري تحميل الرسائل الأقدم…' : 'تحميل رسائل أقدم'}
                          </button>
                        </div>
                      ) : detail.messages.length > 0 ? (
                        <div className="mb-2 text-center text-[10px] text-muted-foreground">
                          بداية المحادثة
                        </div>
                      ) : null}
                      {detail.messages.map((m, index) => {
                        const mine = m.direction === 'outbound';
                        const meta = bubbleMeta(m);
                        const botish =
                          m.origin === 'AI'
                          || m.origin === 'BOT'
                          || m.origin === 'SYSTEM'
                          || m.origin === 'HANDOFF_ACK'
                          || m.origin === 'UNKNOWN';
                        const showDay =
                          index === 0
                          || dayKey(detail.messages[index - 1]!.occurredAt) !== dayKey(m.occurredAt);
                        return (
                          <div key={m.messageId}>
                            {showDay ? (
                              <div className="my-3 flex justify-center" dir="rtl">
                                <span className="rounded-lg bg-card/95 px-3 py-1 text-[10px] font-medium text-muted-foreground shadow-sm ring-1 ring-border">
                                  {dayLabel(m.occurredAt)}
                                </span>
                              </div>
                            ) : null}
                            <div
                              className={`flex ${mine ? 'justify-end' : 'justify-start'}`}
                            >
                            <div
                              className={`relative max-w-[min(85%,28rem)] rounded-lg px-2.5 pb-1.5 pt-1.5 text-[14.2px] leading-snug shadow-sm ${
                                mine
                                  ? botish
                                    ? 'rounded-tr-none bg-card text-foreground'
                                    : 'rounded-tr-none bg-primary-soft text-foreground'
                                  : 'rounded-tl-none bg-card text-foreground'
                              }`}
                              dir="auto"
                            >
                              {meta ? (
                                <div className="mb-1 flex" dir="rtl">
                                  <span className={`rounded-full px-2 py-0.5 text-[9px] font-black ${
                                    m.origin === 'AI' || m.origin === 'BOT'
                                      ? 'bg-info-soft text-info'
                                      : m.origin === 'HUMAN' || m.origin === 'HUMAN_ERP' || m.origin === 'HUMAN_WHATSAPP'
                                        ? 'bg-success-soft text-success'
                                        : 'bg-muted-foreground/15 text-foreground'
                                  }`}>
                                    {meta}
                                  </span>
                                </div>
                              ) : null}
                              <p className="whitespace-pre-wrap wrap-break-word">{m.text || '—'}</p>
                              <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-muted-foreground">
                                <span>{formatBubbleTime(m.occurredAt)}</span>
                                {mine ? (
                                  <CheckCheck
                                    className={`h-3.5 w-3.5 ${
                                      m.deliveryStatus === 'read' || m.deliveryStatus === 'READ'
                                        ? 'text-info'
                                        : 'text-muted-foreground'
                                    }`}
                                  />
                                ) : null}
                              </div>
                            </div>
                          </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {showNewBelow ? (
                  <button
                    type="button"
                    onClick={() => scrollMessagesToBottom('smooth')}
                    className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-card px-3 py-1.5 text-xs font-medium text-success shadow-lg ring-1 ring-border hover:bg-muted"
                  >
                    رسائل جديدة
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>

              <footer className="shrink-0 border-t border-border bg-card px-2 py-2 sm:px-3">
                {!composerEnabled && detail ? (
                  <p className="mb-1.5 px-1 text-center text-[11px] text-muted-foreground">
                    استلم المحادثة أولاً عشان تقدر تبعت كاستقبال.
                  </p>
                ) : null}
                <div className="mx-auto flex max-w-3xl items-end gap-2">
                  <textarea
                    ref={composerRef}
                    value={draft}
                    disabled={!composerEnabled || sending || !detail}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(pointer: fine)').matches) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    placeholder={
                      composerEnabled ? 'اكتب رسالة…' : 'الاستلام مطلوب قبل الإرسال'
                    }
                    rows={1}
                    className="max-h-32 min-h-11 min-w-0 flex-1 resize-none rounded-xl border-0 border border-border bg-surface-muted px-3 py-2.5 text-base lg:text-sm text-foreground placeholder:text-foreground/60 outline-none focus:ring-1 focus:ring-success/50 disabled:opacity-50"
                  />
                  <Button
                    type="button"
                    disabled={!composerEnabled || sending || !draft.trim()}
                    onClick={() => void send()}
                    className="h-11 w-11 shrink-0 rounded-full bg-success p-0 hover:bg-success/90 disabled:opacity-40"
                    aria-label="إرسال"
                  >
                    <Send className="h-4 w-4" />
                  </Button>
                </div>
              </footer>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
