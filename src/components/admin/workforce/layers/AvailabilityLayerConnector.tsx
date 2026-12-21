'use client';

export function AvailabilityLayerConnector() {
  return (
    <div className="flex justify-center py-0.5" aria-hidden="true">
      <div className="flex flex-col items-center text-muted-foreground">
        <div className="h-2 w-px bg-secondary-hover" />
        <span className="text-[10px] leading-none">↓</span>
        <div className="h-2 w-px bg-secondary-hover" />
      </div>
    </div>
  );
}
