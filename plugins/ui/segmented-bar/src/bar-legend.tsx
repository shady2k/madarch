import type { ReactElement } from "react";
import { cn, type UiComponentContext, type UiSegmentedBarSegment, type UiTooltipProps } from "@madarch/contract-ui";
import { formatShare, language, paletteClass } from "./model.ts";

interface LegendRowProps {
  readonly context: UiComponentContext;
  readonly segment: UiSegmentedBarSegment;
  readonly whole: number;
  readonly setHovered: (key: string | null) => void;
}

function LegendRow({ context, segment, whole, setHovered }: LegendRowProps): ReactElement {
  const Tooltip = context.component<UiTooltipProps>("ui.tooltip");
  const localized = language();
  const zero = segment.value <= 0;
  const share = formatShare(segment.value, whole, localized);
  const description = zero ? segment.exactValue : `${segment.exactValue} · ${share}`;
  const row = (
    <span
      tabIndex={0}
      className={cn("ui-segmented-bar-legend-row", zero && "ui-segmented-bar-zero")}
      onPointerEnter={() => {
        setHovered(segment.key);
      }}
      onPointerLeave={() => {
        setHovered(null);
      }}
      onFocus={() => {
        setHovered(segment.key);
      }}
      onBlur={() => {
        setHovered(null);
      }}
    >
      <span aria-hidden="true" className={cn("ui-segmented-bar-dot", paletteClass(segment.paletteIndex))} />
      <span data-part="legend-label" className={zero ? "text-muted" : "text-secondary"}>
        {segment.label}
      </span>
      <span data-part="legend-value" className={cn("ui-segmented-bar-value", zero ? "text-muted" : "text-ink")}>
        {segment.formattedValue}
      </span>
    </span>
  );
  return <Tooltip content={description}>{row}</Tooltip>;
}

export function SegmentedBarLegend({
  context,
  segments,
  whole,
  hovered,
  setHovered,
}: {
  readonly context: UiComponentContext;
  readonly segments: readonly UiSegmentedBarSegment[];
  readonly whole: number;
  readonly hovered: string | null;
  readonly setHovered: (key: string | null) => void;
}): ReactElement {
  return (
    <ul className="ui-segmented-bar-legend" data-part="legend" data-hovered={hovered ?? ""}>
      {segments.map((segment) => (
        <li
          key={segment.key}
          data-part="legend-item"
          data-segment={segment.key}
          data-zero={segment.value <= 0 ? "true" : "false"}
          className="ui-segmented-bar-legend-item"
        >
          <LegendRow context={context} segment={segment} whole={whole} setHovered={setHovered} />
        </li>
      ))}
    </ul>
  );
}
