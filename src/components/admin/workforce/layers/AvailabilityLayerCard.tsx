'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  AVAILABILITY_LAYER_STATUS_AR,
  type AvailabilityLayerAction,
  type AvailabilityLayerView,
} from '@/lib/availability/buildAvailabilityLayers';
import { AvailabilityLayerEffect } from '@/components/admin/workforce/layers/AvailabilityLayerEffect';
import { cn } from '@/lib/utils';

const STATUS_CLASS: Record<string, string> = {
  APPLIED: 'border-success/40 text-success',
  NOT_APPLICABLE: 'border-border text-muted-foreground',
  NO_DATA: 'border-border text-muted-foreground',
  OVERRIDDEN: 'border-warning/40 text-warning',
  BLOCKING: 'border-destructive/50 text-destructive',
  INFORMATIONAL: 'border-info/40 text-info',
  WARNING: 'border-warning/50 text-warning',
};

export function AvailabilityLayerCard({
  layer,
  expanded,
  onToggle,
  onAction,
}: {
  layer: AvailabilityLayerView;
  expanded: boolean;
  onToggle: () => void;
  onAction: (action: AvailabilityLayerAction) => void;
}) {
  return (
    <section
      className={cn(
        'rounded-lg border px-3 py-2.5 transition-colors',
        layer.emphasized
          ? 'border-success/50 bg-success-soft shadow-[0_0_0_1px_color-mix(in_srgb,var(--success)_15%,transparent)]'
          : layer.isDecidingCause
            ? 'border-warning/40 bg-warning-soft'
            : 'border-border bg-card/40',
        layer.status === 'BLOCKING' && !layer.emphasized && 'border-destructive/30',
      )}
      data-layer-key={layer.key}
      aria-labelledby={`layer-title-${layer.key}`}
    >
      <button
        type="button"
        className="flex w-full items-start gap-2 text-right"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <span
          className={cn(
            'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
            layer.emphasized
              ? 'bg-success text-success-foreground'
              : 'bg-muted text-foreground',
          )}
        >
          {layer.order}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4
              id={`layer-title-${layer.key}`}
              className={cn(
                'text-sm font-medium',
                layer.emphasized ? 'text-success' : 'text-foreground',
              )}
            >
              {layer.titleAr}
            </h4>
            <Badge
              variant="outline"
              className={cn('text-[10px]', STATUS_CLASS[layer.status])}
            >
              {AVAILABILITY_LAYER_STATUS_AR[layer.status]}
            </Badge>
            {layer.isDecidingCause && (
              <Badge
                variant="outline"
                className="text-[10px] border-warning/50 text-warning"
              >
                مصدر القرار
              </Badge>
            )}
            {layer.key === 'LEGACY_OVERRIDES' && (
              <Badge variant="outline" className="text-[10px] text-warning border-warning/30">
                نظام قديم
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">{layer.summaryAr}</p>
          {layer.sourceCode && (
            <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{layer.sourceCode}</p>
          )}
        </div>
        <span className="text-[10px] text-muted-foreground shrink-0 mt-1">
          {expanded ? 'إخفاء' : 'تفاصيل'}
        </span>
      </button>

      {expanded && (
        <div className="mt-3 space-y-2 border-t border-border/80 pt-2">
          <p className="text-[11px] text-muted-foreground">{layer.descriptionAr}</p>
          {layer.effectAr && (
            <p className="text-xs text-foreground whitespace-pre-line">{layer.effectAr}</p>
          )}
          <AvailabilityLayerEffect snapshot={layer.snapshot} effectAr={null} />

          {layer.warnings.length > 0 && (
            <ul className="space-y-0.5 text-[11px] text-warning">
              {layer.warnings.map((w, i) => (
                <li key={i}>⚠ {w}</li>
              ))}
            </ul>
          )}

          {Array.isArray(layer.data.chronologyAr) &&
            (layer.data.chronologyAr as string[]).length > 0 && (
              <ol className="space-y-0.5 text-[11px] text-muted-foreground list-decimal list-inside">
                {(layer.data.chronologyAr as string[]).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ol>
            )}

          {layer.actions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {layer.actions.map((action) => (
                <Button
                  key={action.key}
                  type="button"
                  size="sm"
                  variant={
                    action.actionType === 'OPEN_LAYER_CONTROL'
                      ? 'default'
                      : action.enabled
                        ? 'secondary'
                        : 'ghost'
                  }
                  disabled={!action.enabled}
                  title={action.disabledReasonAr}
                  className={
                    action.actionType === 'OPEN_LAYER_CONTROL'
                      ? 'text-[11px] h-7 bg-warning hover:bg-warning/90 text-warning-foreground'
                      : 'text-[11px] h-7'
                  }
                  onClick={() => onAction(action)}
                >
                  {action.labelAr}
                </Button>
              ))}
            </div>
          )}

          <details className="text-[10px] text-muted-foreground">
            <summary className="cursor-pointer text-muted-foreground">عرض التفاصيل التقنية</summary>
            <pre className="mt-1 max-h-40 overflow-auto rounded bg-black/40 p-2 font-mono whitespace-pre-wrap">
              {JSON.stringify(
                {
                  key: layer.key,
                  status: layer.status,
                  sourceCode: layer.sourceCode,
                  data: layer.data,
                },
                null,
                2,
              )}
            </pre>
          </details>
        </div>
      )}
    </section>
  );
}
