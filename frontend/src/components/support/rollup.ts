import type { BotSummary, DataFeed, DataQualityIssue } from '../../api';

/** Feed states that mean "something is wrong" (not merely off or unconfigured). */
const FAILING_FEED_STATES = new Set(['failing', 'stale']);

/** A run still marked running after this long is reported as stuck. */
export const STUCK_RUN_MINUTES = 60;

export function failingFeeds(feeds: DataFeed[]): DataFeed[] {
  return feeds.filter((f) => FAILING_FEED_STATES.has(f.state));
}

export function botsNeedingAttention(
  bots: BotSummary[],
  now: number = Date.now()
): { failed: BotSummary[]; stuck: BotSummary[]; overdue: BotSummary[] } {
  const stuck = bots.filter((b) => {
    if (!b.running || !b.last_run) return false;
    const started = Date.parse(b.last_run.started_at);
    return (
      b.last_run.status === 'running' &&
      Number.isFinite(started) &&
      now - started > STUCK_RUN_MINUTES * 60_000
    );
  });
  return {
    failed: bots.filter((b) => b.last_run?.status === 'failed'),
    stuck,
    overdue: bots.filter((b) => b.overdue),
  };
}

export function issueCounts(issues: DataQualityIssue[]) {
  return {
    high: issues.filter((i) => i.severity === 'high').length,
    medium: issues.filter((i) => i.severity === 'medium').length,
    low: issues.filter((i) => i.severity === 'low').length,
  };
}
