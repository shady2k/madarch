import { useState, type ReactElement } from "react";
import {
  cn,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiSegmentedBarProps,
  type UiSegmentedBarSegment,
} from "@madarch/contract-ui";
import { SegmentedBarHeader } from "./bar-header.tsx";
import { SegmentedBarLegend } from "./bar-legend.tsx";
import { SegmentedBarTrack } from "./bar-track.tsx";
import { spaceClasses } from "./spacing.ts";

function BarUnknown({
  root,
  testId,
  text,
}: {
  readonly root: string;
  readonly testId: string | undefined;
  readonly text: string;
}): ReactElement {
  return (
    <div className={root} data-testid={testId} data-state="unknown">
      <p className="ui-segmented-bar-empty">{text}</p>
    </div>
  );
}

function segmentsOf(raw: { readonly segments?: readonly UiSegmentedBarSegment[] }): readonly UiSegmentedBarSegment[] {
  return raw.segments ?? [];
}

interface BarBodyProps {
  readonly context: UiComponentContext;
  readonly raw: UiSegmentedBarProps;
  readonly root: string;
  readonly testId: string | undefined;
}

function BarBody({ context, raw, root, testId }: BarBodyProps): ReactElement {
  const [hovered, setHovered] = useState<string | null>(null);
  const segments = segmentsOf(raw);
  const whole = segments.reduce((sum, segment) => sum + (segment.value > 0 ? segment.value : 0), 0);
  const drawn = segments.filter((segment) => segment.value > 0);
  return (
    <div className={root} data-testid={testId} data-state={whole > 0 ? "filled" : "empty"}>
      <SegmentedBarHeader
        context={context}
        label={raw.label}
        total={raw.total}
        totalTitle={raw.totalTitle}
        badges={raw.badges ?? []}
      />
      <SegmentedBarTrack
        context={context}
        drawn={drawn}
        whole={whole}
        estimated={raw.estimated === true}
        summaryLabel={raw.summaryLabel}
        hovered={hovered}
        setHovered={setHovered}
      />
      <SegmentedBarLegend
        context={context}
        segments={segments}
        whole={whole}
        hovered={hovered}
        setHovered={setHovered}
      />
    </div>
  );
}

export default function SegmentedBarPlugin({
  context,
  props,
}: UiReactComponentProps<UiSegmentedBarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSegmentedBarProps;
  const root = cn("ui-segmented-bar w-full max-w-2xl", spaceClasses(raw.space), raw.className);
  const testId = raw.testId ?? raw["data-testid"];
  if (raw.emptyText !== undefined) return <BarUnknown root={root} testId={testId} text={raw.emptyText} />;
  return <BarBody context={context} raw={raw} root={root} testId={testId} />;
}
