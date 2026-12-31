import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiCollectionActionItem,
  type UiCollectionActionsProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const ALIGN = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
} as const;

interface ActionAttrs {
  readonly disabled?: boolean;
  readonly "aria-label"?: string;
  readonly "aria-pressed"?: boolean;
  readonly "data-testid"?: string;
  readonly onClick?: () => void;
}

function actionAttrs(action: UiCollectionActionItem): ActionAttrs {
  const attrs: {
    disabled?: boolean;
    "aria-label"?: string;
    "aria-pressed"?: boolean;
    "data-testid"?: string;
    onClick?: () => void;
  } = {};
  if (action.disabled !== undefined) attrs.disabled = action.disabled;
  if (action.ariaLabel) attrs["aria-label"] = action.ariaLabel;
  if (action.pressed !== undefined) attrs["aria-pressed"] = action.pressed;
  if (action.testId) attrs["data-testid"] = action.testId;
  if (action.onClick) attrs.onClick = action.onClick;
  return attrs;
}

function ActionIcon({
  context,
  action,
}: {
  readonly context: UiComponentContext;
  readonly action: UiCollectionActionItem;
}): ReactElement | null {
  if (!action.icon || !context.hasReactComponent?.("ui.icon")) return null;
  const Icon = context.component<UiIconProps>("ui.icon");
  return <Icon name={action.icon} size={14} />;
}

function ActionButton({
  context,
  action,
}: {
  readonly context: UiComponentContext;
  readonly action: UiCollectionActionItem;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const link = action.href ? { href: action.href } : { type: "button" as const };
  return (
    <Button {...link} variant={action.variant ?? "outline"} size={action.size ?? "sm"} {...actionAttrs(action)}>
      <ActionIcon context={context} action={action} />
      {action.label as ReactNode}
    </Button>
  );
}

export default function CollectionActions({
  context,
  props,
}: UiReactComponentProps<UiCollectionActionsProps>): ReactElement {
  const raw = (props ?? context.props) as UiCollectionActionsProps;
  const testId = raw.testId ?? raw["data-testid"] ?? "collection-actions";
  const align = raw.align ? ALIGN[raw.align] : ALIGN.start;
  return (
    <div
      role="group"
      className={cn("flex flex-wrap items-center gap-1.5", align, raw.className)}
      {...(raw.label ? { "aria-label": raw.label } : {})}
      data-testid={testId}
    >
      {(raw.actions ?? []).map((action) => (
        <ActionButton key={action.id} context={context} action={action} />
      ))}
      {raw.children as ReactNode}
    </div>
  );
}
