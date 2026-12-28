import { Fragment, type ReactElement } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import {
  cn,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiComponentType,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const CONTENT_CLASS =
  "wiki-menu-layer min-w-[10rem] max-w-[calc(100vw-2rem)] max-h-80 overflow-auto rounded-[var(--radius-card)] border border-line bg-[var(--surface-menu)] p-1 text-small text-ink shadow-[var(--shadow-low)] outline-none";

const ITEM_CLASS =
  "relative flex min-w-0 cursor-pointer select-none items-start gap-2 rounded-[var(--radius-control)] py-1.5 pl-7 pr-2.5 text-small text-ink whitespace-normal break-words [overflow-wrap:anywhere] outline-none focus:bg-[var(--surface-hover)] data-[disabled]:pointer-events-none data-[disabled]:opacity-50";

function ChoiceMenuItem({
  option,
  testId,
  Icon,
}: {
  readonly option: UiChoiceMenuProps["options"][number];
  readonly testId?: string;
  readonly Icon: UiComponentType<UiIconProps>;
}): ReactElement {
  return (
    <Fragment>
      {option.separatorBefore ? <DropdownMenuPrimitive.Separator className="my-1 h-px bg-line" /> : null}
      <DropdownMenuPrimitive.RadioItem
        value={option.value}
        data-testid={testId === undefined ? undefined : `${testId}-${option.value}`}
        className={ITEM_CLASS}
      >
        <DropdownMenuPrimitive.ItemIndicator className="absolute left-2 top-2 inline-flex items-center">
          <Icon name="check" size={14} />
        </DropdownMenuPrimitive.ItemIndicator>
        <span className="min-w-0 flex-1">
          <span className="block break-words [overflow-wrap:anywhere]">{option.label}</span>
          {option.description ? (
            <span className="mt-0.5 block break-words text-meta font-normal text-muted [overflow-wrap:anywhere]">
              {option.description}
            </span>
          ) : null}
        </span>
      </DropdownMenuPrimitive.RadioItem>
    </Fragment>
  );
}

function ChoiceMenuList({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiChoiceMenuProps;
}): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        align={raw.compactIcon ? "end" : "start"}
        sideOffset={4}
        collisionPadding={16}
        className={CONTENT_CLASS}
      >
        <DropdownMenuPrimitive.Label className="px-2.5 py-1.5 text-small font-medium text-muted">
          {raw.label}
        </DropdownMenuPrimitive.Label>
        <DropdownMenuPrimitive.Separator className="my-1 h-px bg-line" />
        <DropdownMenuPrimitive.RadioGroup value={raw.value} onValueChange={raw.onChange}>
          {raw.options.map((option) => (
            <ChoiceMenuItem
              key={option.value}
              option={option}
              Icon={Icon}
              {...(raw.testId !== undefined ? { testId: raw.testId } : {})}
            />
          ))}
        </DropdownMenuPrimitive.RadioGroup>
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

function isChoiceDisabled(raw: UiChoiceMenuProps) {
  return raw.disabledReason != null || raw.loadingLabel !== undefined;
}

function resolveChoiceMeta(raw: UiChoiceMenuProps) {
  const current = raw.options.find((option) => option.value === raw.value) ?? raw.options[0];
  const currentLabel = current?.label ?? "";

  const triggerText = `${raw.labelled ? `${raw.label}: ` : ""}${currentLabel}`;
  const rootProps = {
    ...(raw.open === undefined ? {} : { open: raw.open }),
    ...(raw.onOpenChange === undefined ? {} : { onOpenChange: raw.onOpenChange }),
  };
  const testAttr = raw.testId !== undefined ? { "data-testid": raw.testId } : {};
  return { currentLabel, disabled: isChoiceDisabled(raw), triggerText, rootProps, testAttr };
}

function compactTrigger(
  context: UiComponentContext,
  raw: UiChoiceMenuProps,
  meta: ReturnType<typeof resolveChoiceMeta>,
  triggerLabel: string,
): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button
      variant="ghost"
      size="icon"
      disabled={meta.disabled}
      disabledReason={raw.disabledReason ?? ""}
      className={cn("shrink-0", raw.className)}
      aria-label={triggerLabel}
      title={triggerLabel}
      {...meta.testAttr}
    >
      <Icon name={raw.compactIcon ?? "chevron-down"} size={16} className="shrink-0" />
    </Button>
  );
}
type TriggerA11yProps = Pick<UiButtonProps, "id" | "aria-describedby" | "aria-invalid" | "aria-required">;
function triggerA11yProps(raw: UiChoiceMenuProps): TriggerA11yProps {
  return {
    ...(raw.id !== undefined ? { id: raw.id } : {}),
    ...(raw["aria-describedby"] !== undefined ? { "aria-describedby": raw["aria-describedby"] } : {}),
    ...(raw["aria-invalid"] !== undefined ? { "aria-invalid": raw["aria-invalid"] } : {}),
    ...(raw["aria-required"] !== undefined ? { "aria-required": raw["aria-required"] } : {}),
  };
}

function renderTrigger(
  context: UiComponentContext,
  raw: UiChoiceMenuProps,
  meta: ReturnType<typeof resolveChoiceMeta>,
): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const triggerLabel = `${raw.label}: ${raw.loadingLabel ?? meta.currentLabel}`;
  if (raw.compactIcon) return compactTrigger(context, raw, meta, triggerLabel);
  return (
    <Button
      variant="outline"
      size="default"
      disabled={meta.disabled}
      disabledReason={raw.disabledReason ?? ""}
      className={cn(
        "ui-choice-menu-trigger h-[var(--control-page)] w-full max-w-full min-w-0 justify-between gap-2 whitespace-nowrap text-left",
        raw.className ?? "sm:w-48",
      )}
      aria-label={triggerLabel}
      title={raw.title ?? triggerLabel}
      {...triggerA11yProps(raw)}
      {...meta.testAttr}
    >
      <span className="min-w-0 flex-1 truncate text-left">{raw.loadingLabel ?? meta.triggerText}</span>
      {raw.loadingLabel ? (
        <span
          aria-hidden="true"
          className="size-3 shrink-0 rounded-full border border-current border-t-transparent motion-safe:animate-spin"
        />
      ) : (
        <Icon name="chevron-down" size={15} className="shrink-0 text-muted" />
      )}
    </Button>
  );
}

export default function ChoiceMenuPlugin({ context, props }: UiReactComponentProps<UiChoiceMenuProps>): ReactElement {
  const raw = (props ?? context.props) as UiChoiceMenuProps;
  const meta = resolveChoiceMeta(raw);

  return (
    <DropdownMenuPrimitive.Root modal={raw.modal ?? true} {...meta.rootProps}>
      <DropdownMenuPrimitive.Trigger asChild disabled={meta.disabled}>
        {renderTrigger(context, raw, meta)}
      </DropdownMenuPrimitive.Trigger>
      <ChoiceMenuList context={context} raw={raw} />
    </DropdownMenuPrimitive.Root>
  );
}
