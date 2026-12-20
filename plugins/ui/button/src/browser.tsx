import { useId, type ReactElement, type ReactNode } from "react";
import type { UiButtonProps, UiButtonSize, UiButtonVariant, UiReactComponentProps } from "@madarch/contract-ui";
import { cn } from "@madarch/ui-primitives";

const BASE_BUTTON =
  "ui-button inline-flex select-none items-center justify-center gap-2 rounded-[var(--radius-control)] border border-transparent font-medium leading-[1.45] outline-none transition-[color,background-color,border-color,box-shadow,opacity] duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:pointer-events-none disabled:opacity-50";

const VARIANT_CLASSES: Readonly<Record<UiButtonVariant, string>> = {
  default:
    "bg-[var(--action-bg)] text-[var(--action-ink)] font-semibold hover:enabled:opacity-90 active:enabled:opacity-100",
  outline: "border-[var(--border-strong)] bg-[var(--surface-card)] text-ink hover:enabled:bg-[var(--surface-hover)]",
  ghost: "bg-transparent text-secondary hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink",
  link: "bg-transparent text-secondary underline underline-offset-2 hover:enabled:text-ink",
};

const SIZE_CLASSES: Readonly<Record<UiButtonSize, string>> = {
  default: "h-7 px-3 text-small",
  sm: "h-7 px-2 text-small",
  content: "h-auto p-0 text-left text-small",
  icon: "size-7 p-0",
  "icon-sm": "size-6 p-0",
};

function buttonTitle(iconOnly: boolean, title: string | undefined, reason: string): string | undefined {
  return iconOnly && title === undefined && reason ? reason : title;
}

function resolveButtonMeta(raw: UiButtonProps, reasonId: string) {
  const variant: UiButtonVariant = raw.variant ?? "default";
  const size: UiButtonSize = raw.size ?? "default";
  const disabled = Boolean(raw.disabled);
  const fit = Boolean(raw.fit);
  const iconOnly = size === "icon" || size === "icon-sm";
  const reason = disabled ? (raw.disabledReason ?? "") : "";
  const title = buttonTitle(iconOnly, raw.title, reason);
  const describedBy = reason ? [raw["aria-describedby"], reasonId].filter(Boolean).join(" ") : raw["aria-describedby"];
  const className = cn(BASE_BUTTON, VARIANT_CLASSES[variant], SIZE_CLASSES[size], fit && "w-fit", raw.className);
  return { variant, size, disabled, fit, iconOnly, reason, title, describedBy, className };
}

function stripCustomProps(raw: UiButtonProps) {
  const {
    variant: _v,
    size: _s,
    fit: _f,
    disabledReason: _dr,
    className: _c,
    children,
    type,
    ref,
    title: _t,
    "aria-describedby": _ad,
    ...rest
  } = raw;
  void [_v, _s, _f, _dr, _c, _t, _ad];
  return { children, type, ref, rest };
}

export default function ButtonPlugin({ context, props }: UiReactComponentProps<UiButtonProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiButtonProps;
  const reasonId = useId();
  const meta = resolveButtonMeta(raw, reasonId);
  const { children, type, ref, rest } = stripCustomProps(raw);

  return (
    <>
      <button
        ref={ref}
        type={type ?? "button"}
        disabled={meta.disabled}
        title={meta.title}
        aria-describedby={meta.describedBy}
        data-variant={meta.variant}
        data-size={meta.size}
        data-disabled={String(meta.disabled)}
        data-fit={String(meta.fit)}
        className={meta.className}
        {...rest}
      >
        {children as ReactNode}
      </button>
      {meta.reason ? (
        <span id={reasonId} className={meta.iconOnly ? "ui-visually-hidden" : "text-small text-muted"}>
          {meta.reason}
        </span>
      ) : null}
    </>
  );
}
