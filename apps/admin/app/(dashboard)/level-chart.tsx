'use client';

// A level over time — a headcount, not a flow.
//
// Why not the area chart: a level drifting from 95 to 99 drawn on a zero-based
// axis is a flat line at the top of a big grey slab, and the change the reader
// came for is invisible. A level is read against its own range, so this axis is
// fitted to the data (with round ticks and their values printed), the line is
// straight segments between real buckets (a smoother would invent overshoot),
// and the first and last points carry their figures. Hovering names any day.
//
// No fill under the line on purpose: on an axis that does not start at zero, a
// filled area claims a magnitude the axis cannot back.

import { useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { SingleBucket } from './single-bucket';

export interface LevelDatum {
  /** The bucket key, e.g. `2026-11-26`. */
  label: string;
  /** `null` is a bucket with no reading; the line breaks there. */
  value: number | null;
}

const VIEW_W = 1000;

const styles = stylex.create({
  wrap: { marginTop: '1.5rem' },
  frame: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    columnGap: '0.625rem',
  },
  yAxis: {
    position: 'relative',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.625rem',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--color-text-secondary)',
    textAlign: 'end',
  },
  tick: {
    position: 'absolute',
    insetInlineEnd: 0,
    transform: 'translateY(-50%)',
    whiteSpace: 'nowrap',
  },
  tickSizer: { visibility: 'hidden', whiteSpace: 'nowrap' },
  plot: { position: 'relative' },
  grid: {
    position: 'absolute',
    insetInline: 0,
    height: 0,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--chart-guide)',
  },
  svg: {
    position: 'absolute',
    insetBlock: 0,
    insetInline: 0,
    width: '100%',
    height: '100%',
    overflow: 'visible',
    color: 'var(--chart-series-1)',
  },
  dot: {
    position: 'absolute',
    width: '0.625rem',
    height: '0.625rem',
    marginLeft: '-0.3125rem',
    marginTop: '-0.3125rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--chart-series-1)',
    boxShadow: '0 0 0 2px var(--color-background-card)',
    pointerEvents: 'none',
  },
  dotLabel: {
    position: 'absolute',
    transform: 'translateY(-170%)',
    paddingInline: '0.375rem',
    paddingBlock: '0.0625rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-background-muted)',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.6875rem',
    fontWeight: 700,
    whiteSpace: 'nowrap',
    color: 'var(--color-text-primary)',
    pointerEvents: 'none',
  },
  labelStart: { transform: 'translate(-10%, -170%)' },
  labelEnd: { transform: 'translate(-90%, -170%)' },
  labelPeak: { transform: 'translate(-50%, -170%)' },
  crosshair: {
    position: 'absolute',
    insetBlock: 0,
    width: '1px',
    backgroundColor: 'var(--chart-guide)',
    pointerEvents: 'none',
  },
  tooltip: {
    position: 'absolute',
    zIndex: 1,
    transform: 'translate(-50%, calc(-100% - 0.75rem))',
    display: 'flex',
    flexDirection: 'column',
    gap: '0.125rem',
    paddingInline: '0.625rem',
    paddingBlock: '0.375rem',
    borderRadius: 'var(--radius-inner)',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'var(--color-border-emphasized)',
    backgroundColor: 'var(--color-background-popover)',
    boxShadow: 'var(--shadow-high)',
    fontSize: '0.6875rem',
    whiteSpace: 'nowrap',
    color: 'var(--color-text-primary)',
    pointerEvents: 'none',
  },
  tooltipDate: { color: 'var(--color-text-secondary)' },
  tooltipValue: {
    fontFamily: 'var(--font-family-code)',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
  },
  // Labels sit under their own point (points run edge to edge, not in slots).
  xAxis: {
    position: 'relative',
    height: '1rem',
    marginTop: '0.5rem',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.625rem',
    color: 'var(--color-text-secondary)',
  },
  xLabel: {
    position: 'absolute',
    top: 0,
    transform: 'translateX(-50%)',
    whiteSpace: 'nowrap',
  },
  xLabelFirst: { transform: 'none' },
  xLabelLast: { transform: 'translateX(-100%)' },
});

export function LevelChart({
  data,
  formatValue,
  formatLabel,
  ariaLabel,
  valueName,
  integer,
  height = 150,
}: {
  data: LevelDatum[];
  formatValue: (value: number) => string;
  formatLabel: (label: string) => string;
  ariaLabel: string;
  valueName: string;
  /** Counts: ticks land on whole numbers. */
  integer?: boolean;
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = data.length;
  const present = data.filter((d): d is LevelDatum & { value: number } => d.value !== null);
  const lo = Math.min(...present.map((d) => d.value));
  const hi = Math.max(...present.map((d) => d.value));

  // Fitted axis: two quiet reference lines, without a zero-based area fill.
  const pad = (hi - lo) * 0.18 || (integer ? 1 : 0.1);
  const min = lo - pad;
  const max = hi + pad;
  const ticks = hi === lo ? [lo] : [hi, lo];
  const x = (i: number) => ((i + 0.5) / Math.max(1, n)) * 100;
  const y = (v: number) => ((max - v) / (max - min)) * 100;

  // Straight segments, broken at every `null`.
  const runs: string[] = [];
  let current: string[] = [];
  data.forEach((d, i) => {
    if (d.value === null) {
      if (current.length) runs.push(current.join(' '));
      current = [];
      return;
    }
    current.push(
      `${current.length ? 'L' : 'M'}${((x(i) / 100) * VIEW_W).toFixed(1)},${y(d.value).toFixed(2)}`,
    );
  });
  if (current.length) runs.push(current.join(' '));

  const lastIndex = data.reduce((found, d, i) => (d.value === null ? found : i), -1);
  const last = data[lastIndex];
  const hovered = hover === null ? null : data[hover];
  const labelEvery = n > 16 ? 4 : n > 10 ? 2 : 1;

  function track(event: React.PointerEvent<HTMLDivElement>): void {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0 || n === 0) return;
    const ratio = (event.clientX - box.left) / box.width;
    setHover(Math.min(n - 1, Math.max(0, Math.floor(ratio * n))));
  }

  if (present.length === 0) return null;
  // One reading has no line to draw: say the figure instead.
  if (n === 1 && present[0]) {
    return <SingleBucket value={formatValue(present[0].value)} />;
  }

  return (
    <div {...stylex.props(styles.wrap)}>
      <div {...stylex.props(styles.frame)}>
        <div
          role="group"
          aria-label={ariaLabel}
          {...stylex.props(styles.plot)}
          style={{ height }}
          onPointerMove={track}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((tick) => (
            <span
              key={tick}
              aria-hidden
              {...stylex.props(styles.grid)}
              style={{ top: `${y(tick)}%` }}
            />
          ))}

          <svg
            viewBox={`0 0 ${VIEW_W} 100`}
            preserveAspectRatio="none"
            aria-hidden
            {...stylex.props(styles.svg)}
          >
            {runs.map((d) => (
              <path
                key={d}
                d={d}
                fill="none"
                pathLength={1}
                data-draw
                stroke="currentColor"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>

          {last && last.value !== null && hover === null && (
            <span
              aria-hidden
              {...stylex.props(styles.dot)}
              style={{ left: `${x(lastIndex)}%`, top: `${y(last.value)}%` }}
            />
          )}
          {ticks.map((tick, i) => (
            <span
              key={`label-${tick}`}
              aria-hidden
              style={{
                position: 'absolute',
                left: 0,
                top: `${y(tick)}%`,
                transform: i === 0 ? 'translateY(-100%)' : undefined,
                fontFamily: 'var(--font-family-code)',
                fontSize: 11,
                color: 'var(--color-text-secondary)',
              }}
            >
              {formatValue(tick)}
            </span>
          ))}
          <div style={{ position: 'absolute', inset: 0, display: 'flex' }}>
            {data.map((d, i) => (
              <div
                key={d.label}
                tabIndex={0}
                aria-label={`${formatLabel(d.label)}: ${valueName} ${d.value === null ? '—' : formatValue(d.value)}`}
                style={{ flex: 1 }}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              />
            ))}
          </div>

          {hovered && hover !== null ? (
            <>
              <span {...stylex.props(styles.crosshair)} style={{ left: `${x(hover)}%` }} />
              {hovered.value !== null ? (
                <span
                  {...stylex.props(styles.dot)}
                  style={{ left: `${x(hover)}%`, top: `${y(hovered.value)}%` }}
                />
              ) : null}
              <span
                {...stylex.props(styles.tooltip)}
                style={{
                  left: `${x(hover)}%`,
                  top: `${y(hovered.value ?? (lo + hi) / 2)}%`,
                }}
              >
                <span {...stylex.props(styles.tooltipDate)}>{formatLabel(hovered.label)}</span>
                <span {...stylex.props(styles.tooltipValue)}>
                  {valueName} {hovered.value === null ? '—' : formatValue(hovered.value)}
                </span>
              </span>
            </>
          ) : null}
        </div>
      </div>

      <div aria-hidden {...stylex.props(styles.frame)}>
        <div {...stylex.props(styles.xAxis)}>
          {data.map((d, i) =>
            i % labelEvery === 0 ? (
              <span
                key={d.label}
                {...stylex.props(
                  styles.xLabel,
                  i === 0 && styles.xLabelFirst,
                  i === n - 1 && styles.xLabelLast,
                )}
                style={{ left: `${x(i)}%` }}
              >
                {formatLabel(d.label)}
              </span>
            ) : null,
          )}
        </div>
      </div>
    </div>
  );
}
