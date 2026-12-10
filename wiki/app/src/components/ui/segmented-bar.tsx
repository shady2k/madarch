/**
 * The kit's segmented bar (ALX-3464; the owner's remark of 2026-12-10): one quantity split into its categories —
 * a filling run's tokens, for instance — as a thin bar with a compact legend, instead of a sentence of numbers.
 *
 * It draws with flex and the design tokens alone: no SVG and no figure library, so it fits a summary card where a
 * chart would be too much. Every colour is one of the kit's `--chart-cat-*` categorical steps, so a category is told
 * apart by hue in the light and the dark scheme alike. Each category's value is written twice: as the reader scans it
 * (a compact number) and in the `title` a mouse rests on (the full one). A category worth zero keeps its row in the
 * legend and leaves the bar, so the legend does not jump when a run's first tokens arrive.
 */
import { useState, type ReactElement } from 'react';
import { cn } from '@/lib/utils.js';
import { Badge } from './badge.js';
import { spaceClasses, type SpaceAround } from './spacing.js';

/** One of the kit's seven categorical steps (`styles/tokens.css`), named by the index the caller gives. */
export type SegmentPaletteIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7;

const PALETTE: Record<SegmentPaletteIndex, string> = {
  1: 'var(--chart-cat-1)',
  2: 'var(--chart-cat-2)',
  3: 'var(--chart-cat-3)',
  4: 'var(--chart-cat-4)',
  5: 'var(--chart-cat-5)',
  6: 'var(--chart-cat-6)',
  7: 'var(--chart-cat-7)',
};

export interface SegmentedBarSegment {
  readonly key: string;
  readonly label: string;
  /** The quantity itself: the bar's parts are as wide as these are to each other. */
  readonly value: number;
  /** The same number as the reader scans it: `74,3 тыс.`. */
  readonly formattedValue: string;
  /** The same number in full, for the title a mouse rests on: `74 304`. */
  readonly exactValue: string;
  readonly paletteIndex: SegmentPaletteIndex;
}

/**
 * A bar publishes no `className` or `style`: it is the kit's own shape, and its colour is a categorical step, never a
 * page's choice (the same contract `ui/card.tsx` keeps).
 */
export interface SegmentedBarProps {
  /** The quantity's name, above the bar: `Токены`. */
  readonly label: string;
  /** The whole as a compact number: `1,14 млн`. */
  readonly total: string;
  /** The whole in full, for the title a mouse rests on. */
  readonly totalTitle?: string;
  /** What the whole is worth saying about it, in a badge: `оценка`, `часть ходов без данных`. */
  readonly badges?: readonly string[];
  readonly segments: readonly SegmentedBarSegment[];
  /** The figure is a preliminary estimate: its parts are drawn a touch softer than a reported one. */
  readonly estimated?: boolean;
  /** When set, the bar has nothing to draw and says this instead of an empty track. */
  readonly emptyText?: string;
  /** What a screen reader hears for the whole figure. */
  readonly summaryLabel: string;
  readonly space?: SpaceAround;
  readonly testId?: string;
}

export function SegmentedBar({ label, total, totalTitle, badges = [], segments, estimated = false, emptyText, summaryLabel, space, testId }: SegmentedBarProps): ReactElement {
  // The category the reader rests on: the others step back, so a part holding a fraction of the whole can be found.
  const [rested, setRested] = useState<string | null>(null);
  if (emptyText !== undefined) {
    return <p className={cn('m-0 text-small text-muted', spaceClasses(space))} data-testid={testId}>{emptyText}</p>;
  }
  // A part is drawn only when it holds something: an empty part would leave a gap in the track with nothing in it.
  const drawn = segments.filter((segment) => segment.value > 0);
  const steppedBack = (key: string): boolean => rested !== null && rested !== key;
  return (
    <div className={cn('w-full min-w-0 max-w-2xl', spaceClasses(space))} role="group" aria-label={summaryLabel} data-testid={testId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-small font-medium text-secondary">{label}</span>
        <span className="flex flex-wrap items-baseline gap-1.5">
          <span className="text-small font-semibold tabular-nums text-ink" title={totalTitle} data-total>{total}</span>
          {badges.map((badge) => <Badge key={badge} variant="outline">{badge}</Badge>)}
        </span>
      </div>
      <div className="mt-1.5 flex h-2 w-full gap-[2px] overflow-hidden rounded-full bg-[var(--surface-active)]" aria-hidden="true" data-track>
        {drawn.map((segment) => (
          <span
            key={segment.key}
            className="h-full min-w-[4px] basis-0 rounded-full transition-[flex-grow,opacity] duration-200 motion-reduce:transition-none"
            style={{ flexGrow: segment.value, background: PALETTE[segment.paletteIndex], opacity: steppedBack(segment.key) ? 0.3 : estimated ? 0.85 : 1 }}
            title={`${segment.label}: ${segment.exactValue}`}
            onMouseEnter={() => setRested(segment.key)}
            onMouseLeave={() => setRested(null)}
            data-segment={segment.key}
            data-value={segment.value}
          />
        ))}
      </div>
      <ul className="m-0 mt-2 flex list-none flex-wrap items-baseline gap-x-4 gap-y-1 p-0">
        {segments.map((segment) => (
          <li
            key={segment.key}
            className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-meta transition-opacity duration-200 motion-reduce:transition-none', steppedBack(segment.key) && 'opacity-40')}
            title={`${segment.label}: ${segment.exactValue}`}
            onMouseEnter={() => setRested(segment.key)}
            onMouseLeave={() => setRested(null)}
            data-legend={segment.key}
          >
            <span className={cn('size-2 shrink-0 rounded-full', segment.value <= 0 && 'opacity-30')} style={{ background: PALETTE[segment.paletteIndex] }} aria-hidden="true" />
            <span className={segment.value > 0 ? 'text-secondary' : 'text-muted'}>{segment.label}</span>
            <span className={cn('tabular-nums', segment.value > 0 ? 'font-medium text-ink' : 'text-muted')}>{segment.formattedValue}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
