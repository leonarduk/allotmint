import type { BotSummary, DataFeed, DataQualityIssue } from '../../api';

/** Feed states that mean "something is wrong" (not merely off or unconfigured). */
const FAILING_FEED_STATES = new Set(['failing', 'stale']);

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
  // Stuck = a "running" record whose lock has lapsed, so the runner no longer
  // honours it (backend/bots/runner.py:running_record). The expiry comes from
  // the server, so this agrees with the runner's per-bot timeout.
  const stuck = bots.filter((b) => {
    // The expiry alone decides: a lapsed lock is stuck whatever `running` says.
    if (!b.lock_expires_at) return false;
    const expires = Date.parse(b.lock_expires_at);
    return Number.isFinite(expires) && now > expires;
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
