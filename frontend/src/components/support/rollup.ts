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
): {
  failed: BotSummary[];
  stuck: BotSummary[];
  overdue: BotSummary[];
  /** Distinct bots in any bucket; a bot can be both failed and overdue. */
  distinct: number;
} {
  const stuck = bots.filter((b) => {
    // Keyed on the run record alone: the separate `running` flag can lag it.
    if (b.last_run?.status !== 'running') return false;
    const started = Date.parse(b.last_run.started_at);
    return (
      Number.isFinite(started) && now - started > STUCK_RUN_MINUTES * 60_000
    );
  });
  const failed = bots.filter((b) => b.last_run?.status === 'failed');
  const overdue = bots.filter((b) => b.overdue);
  const distinct = new Set([...failed, ...stuck, ...overdue].map((b) => b.id));
  return { failed, stuck, overdue, distinct: distinct.size };
}

export function issueCounts(issues: DataQualityIssue[]) {
  const n = (sev: string) => issues.filter((i) => i.severity === sev).length;
  const high = n('high');
  const medium = n('medium');
  const low = n('low');
  // Severities outside high/medium/low are still issues; don't hide them.
  return { high, medium, low, other: issues.length - high - medium - low };
}
