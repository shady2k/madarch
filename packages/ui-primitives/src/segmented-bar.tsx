import { useState, type ReactElement } from "react";
import { BarLegend } from "./segmented-bar-legend.tsx";
import {
  BarHeader,
  BarTrack,
  formatShare,
  type SegmentedBarPalette,
  type SegmentedBarSegment,
} from "./segmented-bar-parts.tsx";
import { spaceClasses, type SpaceAround } from "./spacing.ts";
import { cn } from "./utils.ts";

export { formatShare, type SegmentedBarPalette, type SegmentedBarSegment };

export interface SegmentedBarProps {
  readonly label: string;
  readonly total: string;
  readonly totalTitle?: string;
  readonly badges?: readonly string[];
  readonly segments: readonly SegmentedBarSegment[];
  readonly estimated?: boolean;
  readonly emptyText?: string;
  readonly summaryLabel: string;
  readonly locale?: string;
  readonly space?: SpaceAround;
  readonly "data-testid"?: string;
}

export function SegmentedBar({
  label,
  total,
  totalTitle,
  badges = [],
  segments,
  estimated = false,
  emptyText,
  summaryLabel,
  locale = "en",
  space,
  "data-testid": testId,
}: SegmentedBarProps): ReactElement {
  const [hovered, setHovered] = useState<string | null>(null);
  const whole = segments.reduce((sum, segment) => sum + (segment.value > 0 ? segment.value : 0), 0);
  const drawn = segments.filter((segment) => segment.value > 0);
  const root = cn("w-full max-w-2xl", spaceClasses(space));
  if (emptyText !== undefined) {
    return (
      <div className={root} data-testid={testId} data-state="unknown">
        <p className="m-0 text-small text-muted">{emptyText}</p>
      </div>
    );
  }
  return (
    <div className={root} data-testid={testId} data-state={whole > 0 ? "filled" : "empty"}>
      <BarHeader label={label} total={total} totalTitle={totalTitle} badges={badges} />
      <BarTrack
        drawn={drawn}
        whole={whole}
        locale={locale}
        hovered={hovered}
        estimated={estimated}
        summaryLabel={summaryLabel}
        onHover={setHovered}
      />
      <BarLegend segments={segments} whole={whole} locale={locale} onHover={setHovered} />
    </div>
  );
}
