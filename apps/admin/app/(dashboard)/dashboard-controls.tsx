'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import * as stylex from '@stylexjs/stylex';
import { useRovingTablist } from './segments/use-roving-tablist';

/** Tracks the selected child's real width, including translated labels and font loading. */
export function useDashboardIndicator(value: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, width: 0 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const selected = node.querySelector<HTMLElement>(
        '[aria-checked="true"], [aria-selected="true"]',
      );
      if (selected) setPosition({ left: selected.offsetLeft, width: selected.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    Array.from(node.children).forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [value]);
  return { ref, position };
}
const styles = stylex.create({
  group: {
    position: 'relative',
    display: 'inline-flex',
    maxWidth: '100%',
    overflowX: 'auto',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--color-background-surface)',
    padding: '0.25rem',
  },
  button: {
    position: 'relative',
    flexShrink: 0,
    minHeight: '2rem',
    whiteSpace: 'nowrap',
    paddingInline: '0.875rem',
    borderRadius: 'var(--radius-full)',
    borderWidth: 0,
    backgroundColor: 'transparent',
    fontFamily: 'inherit',
    fontSize: '0.8125rem',
    fontWeight: 500,
    color: 'var(--color-text-secondary)',
    cursor: 'pointer',
    ':focus-visible': { outline: '2px solid var(--brand-ink)', outlineOffset: '-2px' },
    ':disabled': { cursor: 'wait', opacity: 0.6 },
  },
  selected: { color: 'var(--color-text-primary)' },
  indicator: {
    position: 'absolute',
    top: '0.25rem',
    bottom: '0.25rem',
    borderRadius: 'var(--radius-full)',
    backgroundColor: 'var(--dashboard-thumb)',
    pointerEvents: 'none',
  },
});

export interface DashboardSegmentedProps<T extends string> {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}
/** Radio group with arrow/Home/End navigation and a reduced-motion-aware 180ms thumb. */
export function DashboardSegmented<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: DashboardSegmentedProps<T>) {
  const { ref, position } = useDashboardIndicator(value);
  const { registerRef, onKeyDown } = useRovingTablist(
    options.map((option) => option.value),
    onChange,
  );
  return (
    <div ref={ref} role="radiogroup" aria-label={label} {...stylex.props(styles.group)}>
      <span
        aria-hidden
        data-dashboard-indicator
        {...stylex.props(styles.indicator)}
        style={position}
      />
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          disabled={disabled}
          tabIndex={option.value === value ? 0 : -1}
          ref={registerRef(index)}
          onKeyDown={(event) => onKeyDown(event, index)}
          onClick={() => onChange(option.value)}
          {...stylex.props(styles.button, option.value === value && styles.selected)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
