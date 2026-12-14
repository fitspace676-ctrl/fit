import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ColumnChart } from './column-chart';
import { LevelChart } from './level-chart';
import { BarRows, SplitBar } from './charts';

const format = (n: number) => String(n);
const label = (day: string) => day;
describe('dashboard foundation charts', () => {
  it('keeps stacked and negative values available to keyboard users', () => {
    render(
      <ColumnChart
        data={[
          { label: 'Day one', value: 12, stack: 3, negative: 2 },
          { label: 'Day two', value: 9 },
        ]}
        formatValue={format}
        formatLabel={label}
        ariaLabel="Takings"
        valueName="Sales"
        stackName="Renewals"
        negativeName="Refunds"
        totalName="Total"
      />,
    );
    const bucket = screen.getByLabelText('Day one: Sales 12, Renewals 3, Refunds 2');
    fireEvent.focus(bucket);
    expect(screen.getByText('Total 15')).toBeInTheDocument();
    expect(screen.getByText('Refunds 2')).toBeInTheDocument();
  });

  it('names a null bucket as missing, rather than zero', () => {
    render(
      <ColumnChart
        data={[
          { label: 'Day one', value: null },
          { label: 'Day two', value: 9 },
        ]}
        formatValue={format}
        formatLabel={label}
        ariaLabel="Takings"
        valueName="Sales"
        noDataLabel="No reading"
      />,
    );
    fireEvent.focus(screen.getByLabelText('Day one: Sales No reading'));
    expect(screen.getByText('Sales No reading')).toBeInTheDocument();
  });

  it('breaks a level line at nulls and exposes readings on keyboard focus', () => {
    const { container } = render(
      <LevelChart
        data={[
          { label: 'Day one', value: 5 },
          { label: 'Day two', value: null },
          { label: 'Day three', value: 8 },
        ]}
        formatValue={format}
        formatLabel={label}
        ariaLabel="Members"
        valueName="Active"
      />,
    );
    expect(container.querySelectorAll('svg path')).toHaveLength(2);
    fireEvent.focus(screen.getByLabelText('Day three: Active 8'));
    expect(screen.getByText('Active 8')).toBeInTheDocument();
  });

  it('keeps split-bar meaning and row metadata as text', () => {
    render(
      <>
        <SplitBar
          parts={[
            { pct: 60, tone: 'a' },
            { pct: 40, tone: 'b' },
          ]}
          ariaLabel="Six card, four cash"
        />
        <BarRows
          ranked
          rows={[
            {
              name: 'Sample plan',
              value: '10',
              sub: 'Captured',
              meta: 'This week',
              parts: [{ pct: 100, tone: 'a' }],
            },
          ]}
        />
      </>,
    );
    expect(screen.getByRole('img', { name: 'Six card, four cash' })).toBeInTheDocument();
    expect(screen.getByText('Captured')).toBeInTheDocument();
    expect(screen.getByText('This week')).toBeInTheDocument();
  });
});
