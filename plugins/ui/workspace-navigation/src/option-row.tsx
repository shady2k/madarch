import type { ReactElement, ReactNode } from "react";
import { cn, type UiButtonProps, type UiIconProps, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Context = UiReactComponentProps["context"];

interface OptionRowProps {
  readonly context: Context;
  readonly icon: string;
  readonly label: string;
  readonly group?: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onToggle: () => void;
  readonly onUp?: () => void;
  readonly onDown?: () => void;
  readonly upDisabled?: boolean;
  readonly downDisabled?: boolean;
}

function OptionRowIcon({
  context,
  icon,
  selected,
}: Pick<OptionRowProps, "context" | "icon" | "selected">): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  return <Icon name={selected ? "check" : icon} size={15} className="shrink-0 text-muted" />;
}

function OptionRowText({ label, group }: Pick<OptionRowProps, "label" | "group">): ReactElement {
  return (
    <>
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {group ? <span className="hidden shrink-0 text-muted md:inline">{group}</span> : null}
    </>
  );
}

interface MoveButtonProps {
  readonly context: Context;
  readonly label: string;
  readonly glyph: "↑" | "↓";
  readonly disabled: boolean;
  readonly onClick?: () => void;
}

function MoveButton({ context, label, glyph, disabled, onClick }: MoveButtonProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={disabled}
      {...(onClick ? { onClick } : {})}
    >
      <span aria-hidden="true" className="text-small leading-none">
        {glyph}
      </span>
    </Button>
  );
}

function MoveButtons({
  context,
  label,
  disabled,
  onUp,
  onDown,
  upDisabled,
  downDisabled,
}: Pick<
  OptionRowProps,
  "context" | "label" | "disabled" | "onUp" | "onDown" | "upDisabled" | "downDisabled"
>): ReactElement {
  const upLabel = t("move-up", { name: label });
  const downLabel = t("move-down", { name: label });
  return (
    <div className="flex shrink-0 items-center gap-1">
      <MoveButton
        context={context}
        label={upLabel}
        glyph="↑"
        disabled={disabled || Boolean(upDisabled)}
        {...(onUp ? { onClick: onUp } : {})}
      />
      <MoveButton
        context={context}
        label={downLabel}
        glyph="↓"
        disabled={disabled || Boolean(downDisabled)}
        {...(onDown ? { onClick: onDown } : {})}
      />
    </div>
  );
}

export function OptionRow(props: OptionRowProps): ReactElement {
  const Button = props.context.component<UiButtonProps>("ui.button");
  return (
    <li className="flex min-w-0 items-center gap-1.5 py-1">
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={props.selected}
        disabled={props.disabled}
        onClick={props.onToggle}
        className={cn("min-w-0 flex-1 justify-start", props.selected && "bg-[var(--surface-active)]")}
      >
        <OptionRowIcon context={props.context} icon={props.icon} selected={props.selected} />
        <OptionRowText label={props.label} {...(props.group ? { group: props.group } : {})} />
      </Button>
      {props.selected ? (
        <MoveButtons
          context={props.context}
          label={props.label}
          disabled={props.disabled}
          {...(props.onUp ? { onUp: props.onUp } : {})}
          {...(props.onDown ? { onDown: props.onDown } : {})}
          {...(props.upDisabled !== undefined ? { upDisabled: props.upDisabled } : {})}
          {...(props.downDisabled !== undefined ? { downDisabled: props.downDisabled } : {})}
        />
      ) : null}
    </li>
  );
}

interface EditorCardProps {
  readonly context: Context;
  readonly title: string;
  readonly description: string;
  readonly selected: number;
  readonly total: number;
  readonly children: ReactNode;
}

export function EditorCard({ context, title, description, selected, total, children }: EditorCardProps): ReactElement {
  const Card = context.component("ui.card");
  const meta = t("selected-count", { selected: String(selected), total: String(total) });
  return <Card title={title} description={description} meta={meta} content={children} />;
}

export function OptionList({
  children,
  empty,
}: {
  readonly children: ReactNode;
  readonly empty: boolean;
}): ReactElement {
  if (empty) return <p className="m-0 text-small text-muted">{t("editor-empty")}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ul className="m-0 flex list-none flex-col p-0">{children}</ul>
    </div>
  );
}
