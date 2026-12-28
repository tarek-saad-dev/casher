'use client';

import { useEffect, useState } from 'react';

/** Ask the server once whether the panel is on, so the button can stay hidden. */
export function useAppointmentsPanelAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch('/api/operations/appointments', { cache: 'no-store' })
      .then((r) => {
        if (alive) setAvailable(r.ok);
      })
      .catch(() => {
        if (alive) setAvailable(false);
      });
    return () => {
      alive = false;
    };
  }, []);
  return available;
}

