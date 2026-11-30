'use client';

import { useEffect, useState } from 'react';
import { Square, Timer } from 'lucide-react';
import type { RunningTimer } from './useTimeTracking';

/** Live "h:mm:ss" since `startedIso`. */
function clock(startedIso: string, nowMs: number): string {
  const total = Math.max(0, Math.floor((nowMs - Date.parse(startedIso)) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

type Props = { timer: RunningTimer; onStop: () => void };

/** The device's running timer: node, live elapsed time, and Stop. Only this chip re-renders every second. */
export default function TimerChip({ timer, onStop }: Props) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  return (
    <div className="timer-chip" role="status" aria-label={`Timer running on ${timer.nodeTitle}`}>
      <Timer size={16} aria-hidden className="timer-chip-icon" />
      <span className="timer-chip-elapsed">{clock(timer.period.started, nowMs)}</span>
      <span className="timer-chip-title" title={timer.nodeTitle}>{timer.nodeTitle}</span>
      <button type="button" className="timer-chip-stop" title="Stop timer (Alt+T on the node)" aria-label="Stop timer" onClick={onStop}>
        <Square size={14} aria-hidden />
      </button>
    </div>
  );
}
