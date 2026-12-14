'use client';

// Columns over time, for money that is a quantity per bucket (a day's takings).
//
// Why columns and not the smoothed area the trend cards used: a curve drawn
// between two days invents revenue on the days around a spike, and a 30-day
// curve with no axis could not be read for a single figure at all. Here every
// bucket is its own bar, the y-axis carries three gridlines with their values,
// the mean is a dashed reference, the best bucket is labelled, and hovering any
// column names its date and figure.
//
// An optional `negative` series (refunds) hangs BELOW the baseline on the same
// scale, so money going out reads as the opposite of money coming in rather than
// as a second line tangled with the first.

import { useEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { SingleBucket, type SingleBucketPart } from './single-bucket';

export interface ColumnDatum {
  /** The bucket key, e.g. `2026-11-26`. */
  label: string;
  /** `null` is a bucket with nothing to measure: no bar, and not a zero. */
  value: number | null;
  /** Drawn downward from the baseline, e.g. refunds. Omit for a one-sided chart. */
  negative?: number;
  /** A second positive part stacked on `value`, so the column is their sum. */
  stack?: number;
}

const styles = stylex.create({
  // Headroom for the peak's label above the tallest column.
  wrap: {
    marginTop: '1.5rem',
    paddingTop: '1.375rem',
  },
  frame: {
    position: 'relative',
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
  // Holds the widest tick label in flow, so the axis column gets its width.
  tickSizer: {
    visibility: 'hidden',
    whiteSpace: 'nowrap',
  },
  plot: {
    position: 'relative',
  },
  grid: {
    position: 'absolute',
    insetInline: 0,
    height: 0,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--chart-guide)',
  },
  baseline: {
    borderTopColor: 'var(--color-border-emphasized)',
  },
  mean: {
    borderTopStyle: 'dashed',
    borderTopColor: 'var(--color-text-secondary)',
    opacity: 0.6,
  },
  meanLabel: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    marginTop: '0.75rem',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.625rem',
    whiteSpace: 'nowrap',
    color: 'var(--color-text-secondary)',
  },
  columns: {
    position: 'absolute',
    insetBlock: 0,
    insetInline: 0,
    display: 'flex',
  },
  column: {
    position: 'relative',
    flex: 1,
    minWidth: 0,
    cursor: 'default',
  },
  // Each half of a column is positioned against the baseline, so a bar grows
  // away from zero in its own direction.
  up: {
    position: 'absolute',
    left: '50%',
    transform: 'translateX(-50%)',
    width: 'calc(100% - 0.625rem)',
    maxWidth: '2.75rem',
    borderTopLeftRadius: '4px',
    borderTopRightRadius: '4px',
    backgroundColor: 'var(--chart-series-1)',
  },
  down: {
    position: 'absolute',
    left: '50%',
    transform: 'translateX(-50%)',
    width: 'calc(100% - 0.625rem)',
    maxWidth: '2.75rem',
    borderBottomLeftRadius: '4px',
    borderBottomRightRadius: '4px',
    backgroundColor: 'var(--alert-ink)',
  },
  // While one column is hovered the rest step back, so the read is one bucket.
  dimmed: {
    opacity: 0.35,
  },
  // A dense chart's every-column figure: the bare number, a size smaller.
  shortLabel: {
    fontSize: '0.625rem',
  },
  // Columns too narrow even for the short figure set it on its side, reading
  // upward, so a 30-day chart still names every day.
  verticalLabel: {
    fontSize: '0.625rem',
    writingMode: 'vertical-rl',
    transform: 'translate(-50%, calc(-100% - 4px)) rotate(180deg)',
  },
  // The extra headroom a standing label needs above the tallest column.
  wrapTall: {
    paddingTop: '2.25rem',
  },
  peakLabel: {
    position: 'absolute',
    left: '50%',
    transform: 'translate(-50%, -125%)',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.6875rem',
    fontWeight: 700,
    whiteSpace: 'nowrap',
    color: 'var(--color-text-primary)',
    pointerEvents: 'none',
  },
  tooltip: {
    position: 'absolute',
    top: 0,
    zIndex: 1,
    transform: 'translate(-50%, -100%)',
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
  tooltipDate: {
    color: 'var(--color-text-secondary)',
  },
  tooltipRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.375rem',
    fontFamily: 'var(--font-family-code)',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
  },
  swatch: {
    width: '0.5rem',
    height: '0.5rem',
    borderRadius: '2px',
  },
  swatchUp: { backgroundColor: 'var(--chart-series-1)' },
  swatchStack: { backgroundColor: 'var(--chart-series-2)' },
  // The stacked part: its own hue, carrying the column's rounded end.
  stacked: {
    position: 'absolute',
    left: '50%',
    transform: 'translateX(-50%)',
    width: 'calc(100% - 0.625rem)',
    maxWidth: '2.75rem',
    borderTopLeftRadius: '4px',
    borderTopRightRadius: '4px',
    backgroundColor: 'var(--chart-series-2)',
  },
  flatTop: {
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
  },
  tooltipTotal: {
    marginTop: '0.125rem',
    paddingTop: '0.25rem',
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'var(--color-border)',
  },
  swatchDown: { backgroundColor: 'var(--alert-ink)' },
  xAxis: {
    display: 'flex',
    marginTop: '0.5rem',
    fontFamily: 'var(--font-family-code)',
    fontSize: '0.625rem',
    color: 'var(--color-text-secondary)',
  },
  // Flex, not text-align: a label wider than its column overflows evenly around
  // its centre, and the end labels lean inward instead of spilling off the plot.
  xLabel: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    justifyContent: 'center',
    whiteSpace: 'nowrap',
    overflow: 'visible',
  },
  xLabelFirst: { justifyContent: 'flex-start' },
  xLabelLast: { justifyContent: 'flex-end' },
});

export function ColumnChart({
  data,
  formatValue,
  formatLabel,
  ariaLabel,
  valueName,
  negativeName,
  stackName,
  totalName,
  meanLabel,
  maxValue,
  integer,
  currentLabel,
  noDataLabel = '—',
  height = 168,
  labelEvery: labelEveryProp,
  labelAll = false,
  formatShort,
}: {
  data: ColumnDatum[];
  /** Renders a figure for the axis, the labels and the tooltip. */
  formatValue: (value: number) => string;
  /** Turns a bucket key into the date the reader expects. */
  formatLabel: (label: string) => string;
  ariaLabel: string;
  /** Series names, shown in the tooltip beside their figure. */
  valueName: string;
  negativeName?: string;
  /** Name of the stacked part, and of the column's sum, for the tooltip. */
  stackName?: string;
  totalName?: string;
  /** When set, a dashed line at the mean of `value`, labelled with this and the figure. */
  meanLabel?: string;
  /** Pins the top of the axis, e.g. 100 for a percentage. */
  maxValue?: number;
  /** Counts: keeps the half-way tick on a whole number. */
  integer?: boolean;
  /** What the tooltip says for a `null` bucket. */
  noDataLabel?: string;
  height?: number;
  /** Optional API bucket key for the current period; defaults to the last measured bucket. */
  currentLabel?: string;
  /** Show every n-th x label; for a narrow plot whose labels would collide. */
  labelEvery?: number;
  /** Write every column's figure above it, not only the best and the latest. */
  labelAll?: boolean;
  /** A narrower figure (no unit) for `labelAll` when the full one would collide. */
  formatShort?: (value: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  // The plot's width, so `labelAll` can shorten its figures, or step back to
  // the best and latest, when the columns are too narrow for every label.
  const plotRef = useRef<HTMLDivElement>(null);
  const [plotWidth, setPlotWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = plotRef.current;
    if (!labelAll || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPlotWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [labelAll]);
  const n = data.length;

  // One bucket compares nothing: say the figure instead of drawing it.
  const only = n === 1 ? data[0] : undefined;
  if (only) {
    const parts: SingleBucketPart[] = [];
    if (stackName || negativeName) {
      parts.push({
        name: valueName,
        amount: only.value ?? 0,
        display: only.value === null ? noDataLabel : formatValue(only.value),
        swatch: 'up',
      });
    }
    if (stackName) {
      parts.push({
        name: stackName,
        amount: only.stack ?? 0,
        display: formatValue(only.stack ?? 0),
        swatch: 'stack',
      });
    }
    if (negativeName) {
      parts.push({
        name: negativeName,
        amount: only.negative ?? 0,
        display: formatValue(only.negative ?? 0),
        swatch: 'down',
      });
    }
    return (
      <SingleBucket
        value={only.value === null ? noDataLabel : formatValue(only.value + (only.stack ?? 0))}
        // A rate (an axis pinned at 100) is read against its whole scale.
        percent={maxValue === 100 && only.value !== null ? only.value : undefined}
        parts={parts}
      />
    );
  }

  // A column's height is its full positive total: the value plus any stacked part.
  const values = data.map((d) => (d.value === null ? 0 : d.value + (d.stack ?? 0)));
  const rawUp = Math.max(1, ...values);
  const upMax = Math.max(1, maxValue ?? rawUp);
  const rawDown = Math.max(0, ...data.map((d) => d.negative ?? 0));
  // Keep the positive plot's height; refunds extend beneath it on the same scale.
  const downMax = rawDown > 0 ? rawDown + (upMax * 4) / height : 0;
  // One scale for both directions: the baseline sits where the two ranges meet.
  const span = upMax + downMax;
  const baseFromTop = (upMax / span) * 100;
  const y = (value: number) => baseFromTop - (value / span) * 100;

  const ticks = [upMax, upMax / 2, 0];
  const measured = data.filter((d) => d.value !== null);
  const mean =
    meanLabel && measured.length > 2
      ? measured.reduce((sum, d) => sum + (d.value ?? 0), 0) / measured.length
      : null;

  const peakIndex = values.reduce((best, v, i) => (v > (values[best] ?? -Infinity) ? i : best), 0);
  // Keep dense date labels readable without changing the underlying buckets.
  const labelEvery = labelEveryProp ?? (n > 16 ? 4 : n > 10 ? 2 : 1);
  const currentIndex = currentLabel
    ? data.findIndex((d) => d.label === currentLabel)
    : data.reduce((last, d, i) => (d.value === null ? last : i), -1);
  const hovered = hover === null ? null : data[hover];
  // Labels are set in a monospace face: about 7px a character at 11px and 6px
  // at 10px, plus a gap. Every column gets its figure when it fits — the full
  // one, else the short one — and otherwise only the best and the latest do.
  const perColumn = plotWidth === null ? Infinity : plotWidth / n;
  const widest = (format: (v: number) => string) =>
    Math.max(0, ...values.filter((v) => v > 0).map((v) => format(v).length));
  const labelMode: 'full' | 'short' | 'vertical' | 'peak' = !labelAll
    ? 'peak'
    : perColumn >= widest(formatValue) * 7 + 8
      ? 'full'
      : !formatShort
        ? 'peak'
        : perColumn >= widest(formatShort) * 6 + 4
          ? 'short'
          : perColumn >= 14
            ? 'vertical'
            : 'peak';
  const columnLabel = (value: number, i: number) => {
    if (hover !== null || n <= 1) return null;
    if (labelMode === 'peak' && i !== peakIndex && i !== currentIndex) return null;
    if (formatShort && (labelMode === 'short' || labelMode === 'vertical'))
      return (
        <span
          {...stylex.props(
            styles.peakLabel,
            labelMode === 'short' ? styles.shortLabel : styles.verticalLabel,
          )}
        >
          {formatShort(value)}
        </span>
      );
    return <span {...stylex.props(styles.peakLabel)}>{formatValue(value)}</span>;
  };

  return (
    <div {...stylex.props(styles.wrap, labelMode === 'vertical' && styles.wrapTall)}>
      <div {...stylex.props(styles.frame)}>
        <div
          ref={plotRef}
          role="group"
          aria-label={ariaLabel}
          {...stylex.props(styles.plot)}
          style={{ height: (height * span) / upMax }}
          onPointerLeave={() => setHover(null)}
        >
          {ticks.map((tick) => (
            <span
              key={tick}
              aria-hidden
              {...stylex.props(styles.grid, tick === 0 && styles.baseline)}
              style={{ top: `${y(tick)}%` }}
            />
          ))}

          <div {...stylex.props(styles.columns)}>
            {data.map((d, i) => {
              const dim = hover !== null && hover !== i;
              return (
                <div
                  key={d.label}
                  {...stylex.props(styles.column)}
                  tabIndex={0}
                  aria-label={`${formatLabel(d.label)}: ${valueName} ${d.value === null ? noDataLabel : formatValue(d.value)}${stackName ? `, ${stackName} ${formatValue(d.stack ?? 0)}` : ''}${negativeName ? `, ${negativeName} ${formatValue(d.negative ?? 0)}` : ''}`}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  onPointerEnter={() => setHover(i)}
                >
                  {d.value === null && (
                    <span
                      style={{
                        position: 'absolute',
                        bottom: `${100 - baseFromTop}%`,
                        left: '50%',
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      —
                    </span>
                  )}
                  {d.value !== null && d.value > 0 ? (
                    <span
                      {...stylex.props(
                        styles.up,
                        (d.stack ?? 0) > 0 && styles.flatTop,
                        dim && styles.dimmed,
                      )}
                      style={{
                        top: `${y(d.value)}%`,
                        bottom: `${100 - baseFromTop}%`,
                      }}
                    >
                      {d.stack ? null : columnLabel(d.value, i)}
                    </span>
                  ) : null}
                  {d.value !== null && d.stack && d.stack > 0 ? (
                    <span
                      {...stylex.props(styles.stacked, dim && styles.dimmed)}
                      style={{
                        top: `${y((d.value ?? 0) + d.stack)}%`,
                        // A 2px surface gap between the two parts of one column.
                        bottom: `calc(${100 - y(d.value ?? 0)}% + ${d.value ? 2 : 0}px)`,
                      }}
                    >
                      {columnLabel((d.value ?? 0) + d.stack, i)}
                    </span>
                  ) : null}
                  {d.value !== null && d.negative && d.negative > 0 ? (
                    <span
                      {...stylex.props(styles.down, dim && styles.dimmed)}
                      style={{
                        top: `${baseFromTop}%`,
                        bottom: `${100 - y(-d.negative)}%`,
                      }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>

          {mean !== null ? (
            <>
              <span
                aria-hidden
                {...stylex.props(styles.grid, styles.mean)}
                style={{ top: `${y(mean)}%` }}
              />
            </>
          ) : null}

          {hovered && hover !== null ? (
            <span
              {...stylex.props(styles.tooltip)}
              style={{
                left: `${((hover + 0.5) / n) * 100}%`,
                top: `${y((hovered.value ?? 0) + (hovered.stack ?? 0))}%`,
              }}
            >
              <span {...stylex.props(styles.tooltipDate)}>{formatLabel(hovered.label)}</span>
              <span {...stylex.props(styles.tooltipRow)}>
                <span {...stylex.props(styles.swatch, styles.swatchUp)} />
                {valueName} {hovered.value === null ? noDataLabel : formatValue(hovered.value)}
              </span>
              {stackName ? (
                <span {...stylex.props(styles.tooltipRow)}>
                  <span {...stylex.props(styles.swatch, styles.swatchStack)} />
                  {stackName} {formatValue(hovered.stack ?? 0)}
                </span>
              ) : null}
              {stackName && totalName ? (
                <span {...stylex.props(styles.tooltipRow, styles.tooltipTotal)}>
                  {totalName} {formatValue((hovered.value ?? 0) + (hovered.stack ?? 0))}
                </span>
              ) : null}
              {negativeName ? (
                <span {...stylex.props(styles.tooltipRow)}>
                  <span {...stylex.props(styles.swatch, styles.swatchDown)} />
                  {negativeName} {formatValue(hovered.negative ?? 0)}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      </div>

      <div aria-hidden {...stylex.props(styles.frame)}>
        <div {...stylex.props(styles.xAxis)}>
          {data.map((d, i) => (
            <span
              key={d.label}
              {...stylex.props(
                styles.xLabel,
                i === 0 && styles.xLabelFirst,
                i === n - 1 && styles.xLabelLast,
              )}
            >
              {i % labelEvery === 0 ? formatLabel(d.label) : ''}
            </span>
          ))}
        </div>
      </div>
      {mean !== null && (
        <div {...stylex.props(styles.meanLabel)}>
          <span
            aria-hidden
            style={{ width: 20, borderTop: '1px dashed var(--color-text-secondary)' }}
          />
          {meanLabel} · {formatValue(integer ? Math.round(mean) : mean)}
        </div>
      )}
    </div>
  );
}
