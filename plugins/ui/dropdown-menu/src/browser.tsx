import type { ReactElement } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiDropdownMenuProps,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { DropdownItems } from "./items.tsx";

const CONTENT_CLASS =
  "wiki-menu-layer min-w-[10rem] max-w-[calc(100vw-2rem)] max-h-80 overflow-auto rounded-[var(--radius-card)] border border-line bg-[var(--surface-menu)] p-1 text-small text-ink shadow-[var(--shadow-low)] outline-none";

type TriggerA11yProps = Pick<UiButtonProps, "id" | "aria-describedby" | "aria-invalid">;

function triggerA11yProps(raw: UiDropdownMenuProps): TriggerA11yProps {
  return {
    ...(raw.id === undefined ? {} : { id: raw.id }),
    ...(raw["aria-describedby"] === undefined ? {} : { "aria-describedby": raw["aria-describedby"] }),
    ...(raw["aria-invalid"] === undefined ? {} : { "aria-invalid": raw["aria-invalid"] }),
  };
}

function resolveTrigger(raw: UiDropdownMenuProps) {
  const current = raw.items.find((item) => item.id === raw.value);
  const triggerLabel = raw.triggerLabel ?? current?.label ?? "";
  const accessible = triggerLabel ? `${raw.label}: ${triggerLabel}` : raw.label;
  return { accessible, triggerLabel, text: raw.labelled ? accessible : triggerLabel || raw.label };
}

function triggerClass(raw: UiDropdownMenuProps): string {
  return cn(
    "ui-dropdown-menu-trigger max-w-full min-w-0 justify-between gap-2 whitespace-nowrap text-left",
    raw.compact ? "h-6 w-fit" : "h-[var(--control-page)] w-full",
    raw.className ?? (raw.compact ? "" : "sm:w-48"),
  );
}

function renderFallbackTrigger(context: UiComponentContext, raw: UiDropdownMenuProps, testId?: string): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const meta = resolveTrigger(raw);
  const disabled = raw.disabled === true || raw.disabledReason != null;
  return (
    <Button
      variant="outline"
      size="default"
      disabled={disabled}
      disabledReason={raw.disabledReason ?? ""}
      className={triggerClass(raw)}
      aria-label={raw["aria-label"] ?? meta.accessible}
      title={raw.title ?? meta.accessible}
      {...triggerA11yProps(raw)}
      {...(testId === undefined ? {} : { "data-testid": testId })}
    >
      <span className="min-w-0 flex-1 truncate text-left">{meta.text}</span>
      <Icon name="chevron-down" size={15} className="shrink-0 text-muted" />
    </Button>
  );
}

function buildRootProps(raw: UiDropdownMenuProps) {
  return {
    ...(raw.open === undefined ? {} : { open: raw.open }),
    ...(raw.defaultOpen === undefined ? {} : { defaultOpen: raw.defaultOpen }),
    ...(raw.onOpenChange === undefined ? {} : { onOpenChange: raw.onOpenChange }),
  };
}

function contentLayout(raw: UiDropdownMenuProps) {
  return {
    align: raw.align ?? "start",
    side: raw.side ?? "bottom",
    sideOffset: raw.sideOffset ?? 4,
    collisionPadding: 16,
    className: cn(CONTENT_CLASS, raw.contentClassName),
  };
}

export default function DropdownMenuPlugin({
  context,
  props,
}: UiReactComponentProps<UiDropdownMenuProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiDropdownMenuProps;
  const disabled = raw.disabled === true || raw.disabledReason != null;
  const testId = raw.testId ?? raw["data-testid"];
  const trigger = raw.trigger ?? renderFallbackTrigger(context, raw, testId);
  return (
    <DropdownMenuPrimitive.Root modal={raw.modal ?? true} {...buildRootProps(raw)}>
      <DropdownMenuPrimitive.Trigger asChild disabled={disabled}>
        {trigger}
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content {...contentLayout(raw)}>
          <DropdownMenuPrimitive.Label className="px-2.5 py-1.5 text-small font-medium text-muted">
            {raw.label}
          </DropdownMenuPrimitive.Label>
          <DropdownMenuPrimitive.Separator className="my-1 h-px bg-line" />
          <DropdownItems context={context} raw={raw} />
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
