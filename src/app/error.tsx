'use client';

import { useEffect } from 'react';

/**
 * Route error boundary. After a deploy, an already-open tab can reference
 * JS chunks that no longer exist (ChunkLoadError) and Next surfaces a raw
 * "Internal Server Error" page. Detect that case and reload once to pick
 * up the new build; otherwise show a recoverable Arabic retry screen.
 */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const isChunkError =
    error?.name === 'ChunkLoadError' ||
    /Loading chunk|Failed to load chunk|dynamically imported module/i.test(
      error?.message ?? '',
    );

  useEffect(() => {
    if (!isChunkError) return;
    const KEY = 'drvo-chunk-reload-at';
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last > 30_000) {
      sessionStorage.setItem(KEY, String(Date.now()));
      window.location.reload();
    }
  }, [isChunkError]);

  return (
    <div className="flex min-h-[50dvh] flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-xl font-bold text-foreground">حدث خطأ غير متوقع</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        {isChunkError
          ? 'تم تحديث النظام، جاري إعادة التحميل…'
          : 'يمكنك إعادة المحاولة، وإذا استمرت المشكلة حدّث الصفحة.'}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => reset()}
          className="inline-flex h-11 items-center rounded-lg bg-brand px-5 text-sm font-semibold text-brand-foreground"
        >
          إعادة المحاولة
        </button>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex h-11 items-center rounded-lg border border-border bg-card px-5 text-sm font-semibold text-foreground"
        >
          تحديث الصفحة
        </button>
      </div>
    </div>
  );
}
