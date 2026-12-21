"use client";

import { useDbToggle } from "@/hooks/useDbToggle";
import { Database, Cloud, Server, Loader2 } from "lucide-react";

export function DbToggleButton() {
  const { currentTarget, isLoading, toggle, dbInfo, error, refresh, unavailable } = useDbToggle();

  // Dev-only feature: /api/db/toggle 404s in production by design.
  if (unavailable) return null;

  if (currentTarget === null && error) {
    // Status fetch failed/timed out: never leave a disabled
    // «جاري التحميل...» spinner in the header forever — offer retry.
    return (
      <button
        type="button"
        onClick={() => void refresh()}
        title={error}
        className="flex h-8 max-md:h-11 items-center gap-1.5 rounded-lg border border-border bg-muted px-2.5 text-xs text-muted-foreground"
      >
        <Database className="size-3.5" />
        <span>إعادة محاولة الاتصال</span>
      </button>
    );
  }

  if (currentTarget === null) {
    return (
      <button
        disabled
        className="flex h-8 max-md:h-11 items-center gap-1.5 rounded-lg border border-border bg-muted px-2.5 text-xs text-muted-foreground cursor-wait"
      >
        <Loader2 className="size-3.5 animate-spin" />
        <span>جاري التحميل...</span>
      </button>
    );
  }

  const isLocal = currentTarget === "local";

  return (
    <button
      onClick={toggle}
      disabled={isLoading}
      className={`
        flex h-8 max-md:h-11 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold
        transition-colors
        ${isLocal 
          ? "bg-info-soft text-info border-info/25 hover:bg-info/15" 
          : "bg-brand-soft text-brand border-brand/20 hover:bg-brand/15"
        }
        ${isLoading ? "opacity-70 cursor-wait" : "cursor-pointer"}
      `}
      title={isLocal 
        ? `الخادم المحلي: ${dbInfo?.local.server || "localhost"}` 
        : `السحابة: ${dbInfo?.cloud.server || "cloud"}`
      }
    >
      {isLoading ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : isLocal ? (
        <Server className="size-3.5" />
      ) : (
        <Cloud className="size-3.5" />
      )}
      
      <span className="hidden sm:inline">
        {isLocal ? "الخادم المحلي" : "السحابة"}
      </span>
      
      <span className="sm:hidden">
        {isLocal ? "محلي" : "سحابة"}
      </span>
      
      <span className={`
        size-1.5 rounded-full bg-current
        ${isLoading ? "animate-pulse" : ""}
      `} />
    </button>
  );
}
