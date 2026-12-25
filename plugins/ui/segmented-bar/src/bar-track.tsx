import type { ReactElement } from "react";
import { cn, type UiComponentContext, type UiSegmentedBarSegment, type UiTooltipProps } from "@madarch/contract-ui";
import { formatShare, language, paletteClass, shareWeight } from "./model.ts";
import { growClass } from "./weights.ts";

function BarStrip({
  context,
  segment,
  whole,
  estimated,
  dimmed,
  setHovered,
}: {
  readonly context: UiComponentContext;
  readonly segment: UiSegmentedBarSegment;
  readonly whole: number;
  readonly estimated: boolean;
  readonly dimmed: boolean;
  readonly setHovered: (key: string | null) => void;
}): ReactElement {
  const Tooltip = context.component<UiTooltipProps>("ui.tooltip");
  const share = formatShare(segment.value, whole, language());
  const strip = (
    <span
      data-part="strip"
      data-segment={segment.key}
      data-estimated={estimated ? "true" : "false"}
      data-dimmed={dimmed ? "true" : "false"}
      className={cn(
        "ui-segmented-bar-strip",
        paletteClass(segment.paletteIndex),
        growClass(shareWeight(segment.value, whole)),
      )}
      onPointerEnter={() => {
        setHovered(segment.key);
      }}
      onPointerLeave={() => {
        setHovered(null);
      }}
    />
  );
  return <Tooltip content={`${segment.label}: ${segment.exactValue} (${share})`}>{strip}</Tooltip>;
}

export function SegmentedBarTrack({
  context,
  drawn,
  whole,
  estimated,
  summaryLabel,
  hovered,
  setHovered,
}: {
  readonly context: UiComponentContext;
  readonly drawn: readonly UiSegmentedBarSegment[];
  readonly whole: number;
  readonly estimated: boolean;
  readonly summaryLabel: string;
  readonly hovered: string | null;
  readonly setHovered: (key: string | null) => void;
}): ReactElement {
  return (
    <div role="img" aria-label={summaryLabel} data-part="track" className="ui-segmented-bar-track">
      {drawn.map((segment) => (
        <BarStrip
          key={segment.key}
          context={context}
          segment={segment}
          whole={whole}
          estimated={estimated}
          dimmed={hovered !== null && hovered !== segment.key}
          setHovered={setHovered}
        />
      ))}
    </div>
  );
}
