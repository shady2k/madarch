/**
 * The kit's segmented bar (ALX-3474): one row that shows how a whole divides into its parts — the row's label, the
 * whole's own total, and the parts as one strip with a compact legend, drawn in the kit's categorical palette. It is
 * built from flex boxes and the kit's class names only, never an `<svg>`: a page shows a distribution without a private
 * renderer (Gate 8, `ui-kit-only` in scripts/check/architecture/ui.ts).
 *
 * A part's width is its share of the parts' own sum, never of the header's total: a provider's total may count
 * something its parts do not hold, and the strip must still fill the row. A part of zero draws no strip, and a part too
 * small to take its proportional width keeps `min-width: 4px`, so 0.2% beside 93% stays visible.
 */
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils.js';
import { Badge } from './badge.js';
import { spaceClasses, type SpaceAround } from './spacing.js';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip.js';

/** One of the kit's categorical colours (`--chart-cat-1` … `--chart-cat-7` in tokens.css). */
export type SegmentedBarPalette = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** One part of the whole: its category, the number it holds, and how that number is written. */
export interface SegmentedBarSegment {
  readonly key: string;
  /** The category's name in the reader's words: `Вход`. */
  readonly label: string;
  readonly value: number;
  /** The value as the row and its legend write it: `74,3 тыс.` */
  readonly formattedValue: string;
  /** The value as a tooltip and a screen reader state it: `74 304` */
  readonly exactValue: string;
  readonly paletteIndex: SegmentedBarPalette;
}

export interface SegmentedBarProps {
  /** The row's own name: `Токены`. */
  readonly label: string;
  /** The whole, as the header states it: `1,14 млн`. */
  readonly total: string;
  /** The whole in full, for the header's tooltip: `Всего: 1 141 438 токенов`. */
  readonly totalTitle?: string;
  /** Quiet marks beside the total, in the kit's outline badge: `оценка`, `часть ходов без данных`. */
  readonly badges?: readonly string[];
  /** The parts, in the order the row and its legend keep them, zeros included. */
  readonly segments: readonly SegmentedBarSegment[];
  /** A part that is the stream's own estimate is drawn softly, never as a report. */
  readonly estimated?: boolean;
  /** When the whole is not known at all, the row says this once and draws no bar. */
  readonly emptyText?: string;
  /** What a screen reader hears in place of the bar. */
  readonly summaryLabel: string;
  readonly space?: SpaceAround;
  readonly 'data-testid'?: string;
}

/** A part's share of the parts' sum, as a tooltip states it: `6,5%`, and `< 0,1%` for a part too small to print. */
export function formatShare(value: number, sum: number, language: string): string {
  const percent = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  if (!(sum > 0) || !(value > 0)) return `${percent.format(0)}%`;
  const share = (value / sum) * 100;
  return share < 0.1 ? `< ${percent.format(0.1)}%` : `${percent.format(Math.min(100, share))}%`;
}

export function SegmentedBar({ label, total, totalTitle, badges = [], segments, estimated = false, emptyText, summaryLabel, space, 'data-testid': testId }: SegmentedBarProps): ReactElement {
  const { i18n } = useTranslation();
  const [hovered, setHovered] = useState<string | null>(null);
  const whole = segments.reduce((sum, segment) => sum + (segment.value > 0 ? segment.value : 0), 0);
  const drawn = segments.filter((segment) => segment.value > 0);
  const quiet = (key: string): string => hovered === null || hovered === key ? 'opacity-100' : 'opacity-35';
  const root = cn('w-full max-w-2xl', spaceClasses(space));
  if (emptyText !== undefined) {
    return (
      <div className={root} data-testid={testId} data-state="unknown">
        <p className="m-0 text-small text-muted">{emptyText}</p>
      </div>
    );
  }
  return (
    <div className={root} data-testid={testId} data-state={whole > 0 ? 'filled' : 'empty'}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-small font-medium text-secondary">{label}</span>
        <span className="flex flex-wrap items-center gap-2">
          <Tooltip>
            {/* A keyboard reader reaches the whole with Tab: the focusable total states the compact number in its name
                and opens the tooltip with the full one, so the figure is no mouse-only answer. */}
            <TooltipTrigger asChild>
              <span data-part="total" tabIndex={totalTitle === undefined ? undefined : 0} className="text-small font-semibold tabular-nums text-ink" aria-label={totalTitle === undefined ? total : `${total} · ${totalTitle}`}>{total}</span>
            </TooltipTrigger>
            {totalTitle === undefined ? null : <TooltipContent>{totalTitle}</TooltipContent>}
          </Tooltip>
          {badges.map((badge) => <Badge key={badge} variant="outline">{badge}</Badge>)}
        </span>
      </div>
      <div role="img" aria-label={summaryLabel} data-part="track" className="mt-1.5 flex h-2 w-full gap-[2px] overflow-hidden rounded-full bg-[var(--surface-active)]">
        {drawn.map((segment) => (
          <Tooltip key={segment.key}>
            <TooltipTrigger asChild>
              <span
                data-part="strip"
                data-segment={segment.key}
                className="h-full transition-[flex-grow,opacity] duration-200 motion-reduce:transition-none"
                style={{
                  flexGrow: segment.value, flexShrink: 1, flexBasis: 0, minWidth: '4px',
                  background: `var(--chart-cat-${String(segment.paletteIndex)})`,
                  opacity: hovered === null || hovered === segment.key ? (estimated ? 0.85 : 1) : 0.35,
                }}
                onPointerEnter={() => setHovered(segment.key)}
                onPointerLeave={() => setHovered(null)}
              />
            </TooltipTrigger>
            <TooltipContent>{`${segment.label}: ${segment.exactValue} (${formatShare(segment.value, whole, i18n.language)})`}</TooltipContent>
          </Tooltip>
        ))}
      </div>
      <ul className="m-0 mt-2 flex list-none flex-wrap items-baseline gap-x-4 gap-y-1 p-0" data-part="legend">
        {segments.map((segment) => {
          const zero = segment.value <= 0;
          const share = formatShare(segment.value, whole, i18n.language);
          // The row is the tooltip's trigger as a whole, as `ui/offline-action.tsx` makes a disabled control one: a
          // keyboard reader reaches it with Tab — the tooltip opens on focus and the description carries the exact
          // number and the share — and resting anywhere on the row, its dot or its word alike, opens it too.
          return (
            <li key={segment.key} data-part="legend-item" data-segment={segment.key} data-zero={zero ? 'true' : 'false'} className={cn('whitespace-nowrap text-meta', quiet(segment.key))}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    tabIndex={0}
                    className="inline-flex items-center gap-1.5"
                    onPointerEnter={() => setHovered(segment.key)}
                    onPointerLeave={() => setHovered(null)}
                    onFocus={() => setHovered(segment.key)}
                    onBlur={() => setHovered(null)}
                  >
                    <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', zero && 'opacity-30')} style={{ background: `var(--chart-cat-${String(segment.paletteIndex)})` }} />
                    <span data-part="legend-label" className={zero ? 'text-muted' : 'text-secondary'}>{segment.label}</span>
                    <span data-part="legend-value" className={cn('font-medium tabular-nums', zero ? 'text-muted' : 'text-ink')}>{segment.formattedValue}</span>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{zero ? segment.exactValue : `${segment.exactValue} · ${share}`}</TooltipContent>
              </Tooltip>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
