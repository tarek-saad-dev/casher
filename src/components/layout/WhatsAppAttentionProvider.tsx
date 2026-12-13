'use client';

import Link from 'next/link';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { MessageCircle, X } from 'lucide-react';
import { usePathname } from 'next/navigation';

type AttentionItem = {
  conversationId: number | string;
  displayName: string | null;
  phone: string;
  lastMessagePreview: string | null;
  lastMessageAt: string;
  unreadCount: number;
};

type WhatsAppAttentionContextValue = {
  count: number;
  refresh: () => Promise<void>;
};

const WhatsAppAttentionContext =
  createContext<WhatsAppAttentionContextValue | null>(null);

export function useWhatsAppAttention() {
  return useContext(WhatsAppAttentionContext) ?? {
    count: 0,
    refresh: async () => {},
  };
}

export default function WhatsAppAttentionProvider({
  children,
}: {
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [items, setItems] = useState<AttentionItem[]>([]);
  const [toastVisible, setToastVisible] = useState(false);
  const [messagingInstalled, setMessagingInstalled] = useState(true);
  const initializedRef = useRef(false);
  const previousCountRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const count = items.length;
  const latest = items[0] ?? null;

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(
        '/api/admin/whatsapp/inbox?filter=unread&limit=200',
        { cache: 'no-store' },
      );

      // Not every authenticated role can access the inbox. Silent fail is
      // intentional: users without access should not see global WhatsApp UI.
      if (!response.ok) {
        if (response.status === 403) {
          const body = await response.json().catch(() => null);
          if (body?.code === 'APP_NOT_INSTALLED') {
            setMessagingInstalled(false);
            setItems([]);
            setToastVisible(false);
          }
        }
        return;
      }

      const data = await response.json();
      const nextItems = Array.isArray(data.items)
        ? (data.items as AttentionItem[])
        : [];
      const nextCount = nextItems.length;

      if (
        initializedRef.current
        && nextCount > previousCountRef.current
        && !pathname.startsWith('/admin/whatsapp/inbox')
      ) {
        setToastVisible(true);
        if (toastTimerRef.current) {
          window.clearTimeout(toastTimerRef.current);
        }
        toastTimerRef.current = window.setTimeout(
          () => setToastVisible(false),
          7000,
        );
      }

      initializedRef.current = true;
      previousCountRef.current = nextCount;
      setItems(nextItems);
    } catch {
      // Global notification should never break the cashier shell.
    }
  }, [pathname]);

  /** The platform console is not a tenant inbox context, and its wizard footer sits where the launcher floats. */
  const onPlatformConsole = pathname.startsWith('/platform');
  const polling = messagingInstalled && !onPlatformConsole;

  useEffect(() => {
    if (!polling) return;
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, 10_000);

    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [refresh, polling]);

  const value = useMemo(
    () => ({ count, refresh }),
    [count, refresh],
  );

  const onInboxPage = pathname.startsWith('/admin/whatsapp/inbox');
  const showLauncher = polling && !onInboxPage;
  const onPosPage = pathname === '/income/pos';

  return (
    <WhatsAppAttentionContext.Provider value={value}>
      {children}

      {showLauncher && count > 0 ? (
        <Link
          href="/admin/whatsapp/inbox"
          aria-label={`عندك ${count} محادثات واتساب محتاجة رد`}
          title={`${count} محادثات واتساب محتاجة رد`}
          className={`${onPosPage ? 'max-md:hidden ' : ''}fixed bottom-[calc(1.25rem+var(--app-safe-area-bottom))] left-[calc(1.25rem+var(--app-safe-area-left))] z-[90] flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg ring-1 ring-border transition hover:scale-105 active:scale-95`}
        >
          <MessageCircle className="h-7 w-7 fill-current/10" strokeWidth={2.4} />
          <span className="absolute -right-1 -top-1 inline-flex min-h-6 min-w-6 items-center justify-center rounded-full border-2 border-card bg-destructive px-1.5 text-[11px] font-black leading-none text-destructive-foreground shadow-lg">
            {count > 99 ? '99+' : count}
          </span>
          <span className="absolute inset-0 -z-10 animate-ping rounded-full bg-primary/20" />
        </Link>
      ) : null}

      {showLauncher && toastVisible && count > 0 ? (
        <div
          role="status"
          aria-live="polite"
          className={`${onPosPage ? 'max-md:hidden ' : ''}fixed bottom-[calc(1.25rem+var(--app-safe-area-bottom))] left-[calc(6rem+var(--app-safe-area-left))] z-[91] w-[min(360px,calc(100vw-7rem))] rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-2xl`}
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
              <MessageCircle className="h-5 w-5" />
            </div>
            <Link
              href="/admin/whatsapp/inbox"
              onClick={() => setToastVisible(false)}
              className="min-w-0 flex-1"
            >
              <div className="text-sm font-black">
                {count === 1
                  ? 'رسالة واتساب محتاجة رد'
                  : `${count} محادثات واتساب محتاجة رد`}
              </div>
              <div className="mt-1 truncate text-xs font-semibold text-foreground">
                {latest?.displayName || latest?.phone || 'عميل جديد'}
              </div>
              {latest?.lastMessagePreview ? (
                <div className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted-foreground">
                  {latest.lastMessagePreview}
                </div>
              ) : null}
            </Link>
            <button
              type="button"
              onClick={() => setToastVisible(false)}
              className="rounded-lg p-1 text-muted-foreground hover:bg-surface-muted hover:text-foreground"
              aria-label="إغلاق التنبيه"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}
    </WhatsAppAttentionContext.Provider>
  );
}
