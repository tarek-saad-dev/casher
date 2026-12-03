'use client';

import {
  OperationsPrimaryActions,
  type OperationsPrimaryActionsProps,
} from './OperationsPrimaryActions';
import { cn } from '@/lib/utils';

export function MobileOperationsActions({ className, ...actions }: OperationsPrimaryActionsProps) {
  return (
    <div
      className={cn(
        'shrink-0 border-t border-border bg-background px-2 pt-2 md:hidden',
        className,
      )}
      style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}
    >
      <OperationsPrimaryActions {...actions} className="mx-auto max-w-lg" />
    </div>
  );
}
