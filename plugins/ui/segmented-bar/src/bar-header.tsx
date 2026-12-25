import type { ReactElement } from "react";
import { type UiBadgeProps, type UiComponentContext, type UiTooltipProps } from "@madarch/contract-ui";

export function SegmentedBarHeader({
  context,
  label,
  total,
  totalTitle,
  badges,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly total: string;
  readonly totalTitle: string | undefined;
  readonly badges: readonly string[];
}): ReactElement {
  const Tooltip = context.component<UiTooltipProps>("ui.tooltip");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const totalNode = (
    <span
      data-part="total"
      tabIndex={totalTitle === undefined ? undefined : 0}
      className="ui-segmented-bar-total"
      aria-label={totalTitle === undefined ? total : `${total} · ${totalTitle}`}
    >
      {total}
    </span>
  );
  return (
    <div className="ui-segmented-bar-head">
      <span className="ui-segmented-bar-label">{label}</span>
      <span className="ui-segmented-bar-summary">
        {totalTitle === undefined ? totalNode : <Tooltip content={totalTitle}>{totalNode}</Tooltip>}
        {badges.map((badge) => (
          <Badge key={badge} variant="outline">
            {badge}
          </Badge>
        ))}
      </span>
    </div>
  );
}
