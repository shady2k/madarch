import { Fragment, type ReactElement } from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import {
  cn,
  type UiComponentContext,
  type UiComponentType,
  type UiDropdownMenuItem,
  type UiDropdownMenuProps,
  type UiIconProps,
} from "@madarch/contract-ui";

const ITEM_CLASS =
  "relative flex min-w-0 cursor-pointer select-none items-start gap-2 rounded-[var(--radius-control)] py-1.5 pl-2.5 pr-2.5 text-small text-ink whitespace-normal break-words [overflow-wrap:anywhere] outline-none focus:bg-[var(--surface-hover)] data-[disabled]:pointer-events-none data-[disabled]:opacity-50";

const RADIO_ITEM_CLASS = "pl-7";

function itemTestId(raw: UiDropdownMenuProps, item: UiDropdownMenuItem): string | undefined {
  return raw.testId === undefined ? undefined : `${raw.testId}-${item.id}`;
}

function ItemBody({
  item,
  Icon,
}: {
  readonly item: UiDropdownMenuItem;
  readonly Icon: UiComponentType<UiIconProps>;
}): ReactElement {
  return (
    <>
      {item.icon ? <Icon name={item.icon} size={14} className="mt-0.5 shrink-0 text-muted" /> : null}
      <span className="min-w-0 flex-1">
        <span className="block break-words [overflow-wrap:anywhere]">{item.label}</span>
        {item.description ? (
          <span className="mt-0.5 block break-words text-meta font-normal text-muted [overflow-wrap:anywhere]">
            {item.description}
          </span>
        ) : null}
      </span>
      {item.shortcut ? (
        <span className="shrink-0 pl-2 text-meta text-muted" aria-hidden>
          {item.shortcut}
        </span>
      ) : null}
    </>
  );
}

function Separator({ item }: { readonly item: UiDropdownMenuItem }): ReactElement | null {
  return item.separatorBefore ? <DropdownMenuPrimitive.Separator className="my-1 h-px bg-line" /> : null;
}

function ActionEntry({
  raw,
  item,
  Icon,
}: {
  readonly raw: UiDropdownMenuProps;
  readonly item: UiDropdownMenuItem;
  readonly Icon: UiComponentType<UiIconProps>;
}): ReactElement {
  return (
    <Fragment>
      <Separator item={item} />
      <DropdownMenuPrimitive.Item
        disabled={item.disabled === true}
        data-testid={itemTestId(raw, item)}
        className={ITEM_CLASS}
        onSelect={() => {
          raw.onSelect?.(item.id);
        }}
      >
        <ItemBody item={item} Icon={Icon} />
      </DropdownMenuPrimitive.Item>
    </Fragment>
  );
}

function RadioEntry({
  raw,
  item,
  Icon,
}: {
  readonly raw: UiDropdownMenuProps;
  readonly item: UiDropdownMenuItem;
  readonly Icon: UiComponentType<UiIconProps>;
}): ReactElement {
  return (
    <Fragment>
      <Separator item={item} />
      <DropdownMenuPrimitive.RadioItem
        value={item.id}
        disabled={item.disabled === true}
        data-testid={itemTestId(raw, item)}
        className={cn(ITEM_CLASS, RADIO_ITEM_CLASS)}
      >
        <DropdownMenuPrimitive.ItemIndicator className="absolute left-2 top-2 inline-flex items-center">
          <Icon name="check" size={14} />
        </DropdownMenuPrimitive.ItemIndicator>
        <ItemBody item={item} Icon={Icon} />
      </DropdownMenuPrimitive.RadioItem>
    </Fragment>
  );
}

export function DropdownItems({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiDropdownMenuProps;
}): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  if (raw.value === undefined) {
    return (
      <>
        {raw.items.map((item) => (
          <ActionEntry key={item.id} raw={raw} item={item} Icon={Icon} />
        ))}
      </>
    );
  }
  return (
    <DropdownMenuPrimitive.RadioGroup
      value={raw.value}
      onValueChange={(value) => {
        raw.onSelect?.(value);
      }}
    >
      {raw.items.map((item) => (
        <RadioEntry key={item.id} raw={raw} item={item} Icon={Icon} />
      ))}
    </DropdownMenuPrimitive.RadioGroup>
  );
}
