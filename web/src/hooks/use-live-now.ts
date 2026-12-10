import { useEffect, useState } from "react";

/**
 * Returns a locally ticking timestamp while active so elapsed timers stay
 * isolated inside leaf panels without forcing parent pages or maps to re-render.
 */
export function useLiveNow(active: boolean, intervalMs = 100): number {
  const [nowMs, setNowMs] = useState(0);

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);

  return nowMs;
}
