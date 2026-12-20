import { useId, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiButtonSize,
  type UiButtonVariant,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const VARIANT_CLASSES: Readonly<Record<UiButtonVariant, string>> = {
  default:
    "border border-transparent bg-[var(--action-bg)] text-[var(--action-ink)] font-semibold hover:enabled:opacity-90 active:enabled:opacity-100",
  ghost: "border border-transparent text-secondary hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink",
  link: "border border-transparent text-secondary underline underline-offset-2 hover:enabled:text-ink",
  outline:
    "border border-[var(--border-strong)] bg-[var(--surface-card)] text-ink hover:enabled:bg-[var(--surface-hover)]",
};

const SIZE_CLASSES: Readonly<Record<UiButtonSize, string>> = {
  default: "h-7 px-3 text-small",
  sm: "h-7 px-2 text-small",
  content: "h-auto p-0 text-left text-small",
  icon: "size-7 p-0",
  "icon-sm": "size-6 p-0",
};

const BASE_BUTTON =
  "ui-button inline-flex select-none items-center justify-center gap-2 rounded-[var(--radius-control)] outline-none transition-[color,background-color,border-color,box-shadow,opacity] duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:pointer-events-none disabled:opacity-50";

function stripCustomProps(raw: UiButtonProps) {
  const {
    variant: _v,
    size: _s,
    fit: _f,
    disabled: _d,
    disabledReason: _dr,
    className: _c,
    title: _t,
    "aria-describedby": _ad,
    children,
    type,
    ref,
    ...rest
  } = raw;
  void [_v, _s, _f, _d, _dr, _c, _t, _ad];
  return { children, type, ref, rest };
}

function resolveTitleAndDesc(raw: UiButtonProps, iconOnly: boolean, reason: string, reasonId: string) {
  const title = iconOnly && raw.title === undefined && reason !== "" ? reason : raw.title;
  const desc = reason !== "" ? [raw["aria-describedby"], reasonId].filter(Boolean).join(" ") : raw["aria-describedby"];
  return { title, desc };
}

function resolveState(raw: UiButtonProps, reasonId: string) {
  const variant: UiButtonVariant = raw.variant ?? "default";
  const size: UiButtonSize = raw.size ?? "default";
  const disabled = Boolean(raw.disabled);
  const fit = Boolean(raw.fit);
  const iconOnly = size === "icon" || size === "icon-sm";
  const reason = disabled ? (raw.disabledReason ?? "") : "";
  const { title, desc } = resolveTitleAndDesc(raw, iconOnly, reason, reasonId);
  const className = cn(BASE_BUTTON, VARIANT_CLASSES[variant], SIZE_CLASSES[size], fit && "w-fit", raw.className);
  return { variant, size, disabled, fit, iconOnly, reason, title, desc, className };
}

export default function ButtonPlugin({ context, props }: UiReactComponentProps<UiButtonProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiButtonProps;
  const reasonId = useId();
  const state = resolveState(raw, reasonId);
  const { children, type, ref, rest } = stripCustomProps(raw);
  const extras = {
    ...(state.title !== undefined ? { title: state.title } : {}),
    ...(state.desc !== undefined ? { "aria-describedby": state.desc } : {}),
  };

  return (
    <>
      <button
        ref={ref}
        type={type ?? "button"}
        disabled={state.disabled}
        data-variant={state.variant}
        data-size={state.size}
        data-disabled={String(state.disabled)}
        data-fit={String(state.fit)}
        className={state.className}
        {...(rest as Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled">)}
        {...extras}
      >
        {children as ReactNode}
      </button>
      {state.reason !== "" ? (
        <span id={reasonId} className={state.iconOnly ? "ui-visually-hidden" : "text-small text-muted"}>
          {state.reason}
        </span>
      ) : null}
    </>
  );
}
