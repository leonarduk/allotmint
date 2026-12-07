export type StepPoint = { date: string; value: number };

type Props = {
  points: StepPoint[];
  label: string;
  /** Extend the last step out to this ISO date (default: the last point). */
  until?: string;
  width?: number;
  height?: number;
  className?: string;
};

/**
 * Tiny step chart of dated figures (#11812). Each value holds until the next
 * date: nothing is interpolated between recorded points. Renders nothing for
 * fewer than two points, since a single figure has no trend.
 */
export function StepSparkline({
  points,
  label,
  until,
  width = 160,
  height = 36,
  className,
}: Props) {
  if (points.length < 2) return null;
  const times = points.map((p) => Date.parse(p.date));
  const end = Math.max(until ? Date.parse(until) : 0, ...times);
  const start = times[0];
  const span = Math.max(end - start, 1);
  const values = points.map((p) => p.value);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const range = Math.max(hi - lo, 1);
  const pad = 2;
  const x = (t: number) => pad + ((t - start) / span) * (width - 2 * pad);
  const y = (v: number) =>
    height - pad - ((v - lo) / range) * (height - 2 * pad);
  let d = `M${x(times[0]).toFixed(1)},${y(values[0]).toFixed(1)}`;
  for (let i = 1; i < points.length; i += 1) {
    d += ` H${x(times[i]).toFixed(1)} V${y(values[i]).toFixed(1)}`;
  }
  d += ` H${x(end).toFixed(1)}`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      className={className}
    >
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
