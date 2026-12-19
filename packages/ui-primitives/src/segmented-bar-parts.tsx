import type { ReactElement } from "react";
import { Badge } from "./badge.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";

export type SegmentedBarPalette = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface SegmentedBarSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly exactValue: string;
  readonly paletteIndex: SegmentedBarPalette;
}

export function formatShare(value: number, sum: number, language = "en"): string {
  const percent = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  if (!(sum > 0) || !(value > 0)) return `${percent.format(0)}%`;
  const share = (value / sum) * 100;
  return share < 0.1 ? `< ${percent.format(0.1)}%` : `${percent.format(Math.min(100, share))}%`;
}

export function BarHeader({
  label,
  total,
  totalTitle,
  badges,
}: {
  readonly label: string;
  readonly total: string;
  readonly totalTitle: string | undefined;
  readonly badges: readonly string[];
}): ReactElement {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <span className="text-small font-medium text-secondary">{label}</span>
      <span className="flex flex-wrap items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              data-part="total"
              {...(totalTitle !== undefined ? { tabIndex: 0 } : {})}
              className="text-small font-semibold tabular-nums text-ink"
              aria-label={totalTitle === undefined ? total : `${total} · ${totalTitle}`}
            >
              {total}
            </span>
          </TooltipTrigger>
          {totalTitle === undefined ? null : <TooltipContent>{totalTitle}</TooltipContent>}
        </Tooltip>
        {badges.map((badge) => (
          <Badge key={badge} variant="outline">
            {badge}
          </Badge>
        ))}
      </span>
    </div>
  );
}

function segmentOpacity(hovered: string | null, key: string, estimated: boolean): number {
  if (hovered === null || hovered === key) return estimated ? 0.85 : 1;
  return 0.35;
}

interface TrackStripProps {
  readonly segment: SegmentedBarSegment;
  readonly whole: number;
  readonly locale: string;
  readonly hovered: string | null;
  readonly estimated: boolean;
  readonly onHover: (key: string | null) => void;
}

function TrackStrip({ segment, whole, locale, hovered, estimated, onHover }: TrackStripProps): ReactElement {
  const style = {
    flexGrow: segment.value,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: "4px",
    background: `var(--chart-cat-${String(segment.paletteIndex)})`,
    opacity: segmentOpacity(hovered, segment.key, estimated),
  };
  const label = `${segment.label}: ${segment.exactValue} (${formatShare(segment.value, whole, locale)})`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-part="strip"
          data-segment={segment.key}
          className="h-full transition-[flex-grow,opacity] duration-200 motion-reduce:transition-none"
          style={style}
          onPointerEnter={() => {
            onHover(segment.key);
          }}
          onPointerLeave={() => {
            onHover(null);
          }}
        />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function BarTrack({
  drawn,
  whole,
  locale,
  hovered,
  estimated,
  summaryLabel,
  onHover,
}: {
  readonly drawn: readonly SegmentedBarSegment[];
  readonly whole: number;
  readonly locale: string;
  readonly hovered: string | null;
  readonly estimated: boolean;
  readonly summaryLabel: string;
  readonly onHover: (key: string | null) => void;
}): ReactElement {
  return (
    <div
      role="img"
      aria-label={summaryLabel}
      data-part="track"
      className="mt-1.5 flex h-2 w-full gap-[2px] overflow-hidden rounded-[var(--radius-full)] bg-[var(--surface-active)]"
    >
      {drawn.map((segment) => (
        <TrackStrip
          key={segment.key}
          segment={segment}
          whole={whole}
          locale={locale}
          hovered={hovered}
          estimated={estimated}
          onHover={onHover}
        />
      ))}
    </div>
  );
}
