import { useEffect, useRef, useState } from 'react';
import { getRefreshPricesProgress } from '../../api';

const POLL_MS = 400;
// ~2s of polls with no progress before saying detail is unavailable (#8055).
const UNAVAILABLE_AFTER_POLLS = 5;

export interface Progress {
  completed: number;
  total: number;
  currentTicker: string | null;
}

/**
 * Polls for incremental progress while a refresh runs. A poll failure is not
 * fatal to the refresh -- it just counts as a poll with no data.
 *
 * On multi-instance Lambda the poll can land on a different container from the
 * one running the refresh and see its idle state (#8055). If no progress has
 * arrived after several polls, say so rather than look like there is none.
 */
export function useRefreshProgress() {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const timer = useRef<number | null>(null);
  // Guards against a poll response landing after the refresh has finished.
  const active = useRef(false);

  const clearTimer = () => {
    active.current = false;
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => clearTimer, []);

  function start() {
    let emptyPolls = 0;
    const markEmptyPoll = () => {
      emptyPolls += 1;
      if (active.current && emptyPolls >= UNAVAILABLE_AFTER_POLLS) {
        setUnavailable(true);
      }
    };
    setProgress(null);
    setUnavailable(false);
    active.current = true;
    timer.current = window.setInterval(() => {
      getRefreshPricesProgress()
        .then((p) => {
          if (!p.running) return markEmptyPoll();
          // Progress reached us, so the run of empty polls is over.
          emptyPolls = 0;
          if (!active.current) return;
          setUnavailable(false);
          setProgress({
            completed: p.completed,
            total: p.total,
            currentTicker: p.current_ticker,
          });
        })
        .catch(markEmptyPoll);
    }, POLL_MS);
  }

  function stop() {
    clearTimer();
    setProgress(null);
    setUnavailable(false);
  }

  return { progress, unavailable, start, stop };
}
