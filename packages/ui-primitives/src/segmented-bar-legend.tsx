import type { ReactElement } from "react";
import { formatShare, type SegmentedBarSegment } from "./segmented-bar-parts.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip.tsx";
import { cn } from "./utils.ts";

interface LegendRowProps {
  readonly segment: SegmentedBarSegment;
  readonly whole: number;
  readonly locale: string;
  readonly onHover: (key: string | null) => void;
}

function LegendChip({
  segment,
  zero,
  enter,
  leave,
}: {
  readonly segment: SegmentedBarSegment;
  readonly zero: boolean;
  readonly enter: () => void;
  readonly leave: () => void;
}): ReactElement {
  return (
    <span
      tabIndex={0}
      className="inline-flex items-center gap-1.5 rounded-[var(--radius-row)] focus-visible:outline-2 focus-visible:outline-offset-2"
      onPointerEnter={enter}
      onPointerLeave={leave}
      onFocus={enter}
      onBlur={leave}
    >
      <span
        aria-hidden="true"
        className={cn("size-2 shrink-0 rounded-full", zero && "opacity-30")}
        style={{ background: `var(--chart-cat-${String(segment.paletteIndex)})` }}
      />
      <span data-part="legend-label" className={zero ? "text-muted" : "text-secondary"}>
        {segment.label}
      </span>
      <span data-part="legend-value" className={cn("font-medium tabular-nums", zero ? "text-muted" : "text-ink")}>
        {segment.formattedValue}
      </span>
    </span>
  );
}

function LegendRow({ segment, whole, locale, onHover }: LegendRowProps): ReactElement {
  const zero = segment.value <= 0;
  const tip = zero ? segment.exactValue : `${segment.exactValue} · ${formatShare(segment.value, whole, locale)}`;
  const enter = () => {
    onHover(segment.key);
  };
  const leave = () => {
    onHover(null);
  };
  return (
    <li
      data-part="legend-item"
      data-segment={segment.key}
      data-zero={zero ? "true" : "false"}
      className="whitespace-nowrap text-meta"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <LegendChip segment={segment} zero={zero} enter={enter} leave={leave} />
        </TooltipTrigger>
        <TooltipContent>{tip}</TooltipContent>
      </Tooltip>
    </li>
  );
}

export function BarLegend({
  segments,
  whole,
  locale,
  onHover,
}: {
  readonly segments: readonly SegmentedBarSegment[];
  readonly whole: number;
  readonly locale: string;
  readonly onHover: (key: string | null) => void;
}): ReactElement {
  return (
    <ul className="m-0 mt-2 flex list-none flex-wrap items-baseline gap-x-4 gap-y-1 p-0" data-part="legend">
      {segments.map((segment) => (
        <LegendRow key={segment.key} segment={segment} whole={whole} locale={locale} onHover={onHover} />
      ))}
    </ul>
  );
}
