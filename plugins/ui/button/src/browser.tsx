import {
  useId,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  cn,
  type UiButtonProps,
  type UiButtonSize,
  type UiButtonVariant,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const VARIANT_CLASSES: Readonly<Record<UiButtonVariant, string>> = {
  default:
    "border border-transparent bg-action-bg text-action-ink font-semibold hover:enabled:opacity-90 active:enabled:opacity-100",
  ghost:
    "border border-transparent font-medium text-secondary hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink",
  link: "border border-transparent font-medium text-secondary underline underline-offset-2 hover:enabled:text-ink",
  outline:
    "border border-[var(--border-strong)] bg-[var(--surface-card)] font-medium text-ink hover:enabled:bg-[var(--surface-hover)]",
};

const LINK_VARIANT_CLASSES: Readonly<Record<UiButtonVariant, string>> = {
  default:
    "border border-transparent bg-action-bg text-action-ink font-semibold no-underline hover:opacity-90 active:opacity-100",
  ghost:
    "border border-transparent font-medium text-secondary no-underline hover:bg-[var(--surface-hover)] hover:text-ink",
  link: "border border-transparent font-medium text-secondary underline underline-offset-2 hover:text-ink",
  outline:
    "border border-[var(--border-strong)] bg-[var(--surface-card)] font-medium text-ink no-underline hover:bg-[var(--surface-hover)]",
};

const SIZE_CLASSES: Readonly<Record<UiButtonSize, string>> = {
  default: "h-7 px-3 text-small",
  sm: "h-7 px-2 text-small",
  content: "h-auto p-0 text-left text-small",
  icon: "size-7 p-0",
  "icon-sm": "size-6 p-0",
};

const BASE_BUTTON =
  "ui-button cursor-pointer select-none rounded-[var(--radius-control)] outline-none transition-[color,background-color,border-color,box-shadow,opacity] duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:pointer-events-none disabled:opacity-50";

const DISPLAY_TOKENS = new Set(["grid", "inline-grid", "block", "inline-block", "flex", "inline-flex"]);

function layoutClasses(size: UiButtonSize, className?: string): string {
  if (size !== "content") return "inline-flex items-center justify-center gap-2";
  const hasDisplay = (className ?? "").split(/\s+/).some((tok) => DISPLAY_TOKENS.has(tok));
  return hasDisplay ? "" : "inline-flex items-center justify-start gap-2";
}

function buildClassName(
  variant: UiButtonVariant,
  size: UiButtonSize,
  fit: boolean,
  isLink: boolean,
  disabled: boolean,
  extra?: string,
): string {
  const variants = isLink ? LINK_VARIANT_CLASSES : VARIANT_CLASSES;
  const linkDisabled = isLink && disabled ? "pointer-events-none opacity-50" : false;
  return cn(
    BASE_BUTTON,
    layoutClasses(size, extra),
    variants[variant],
    SIZE_CLASSES[size],
    fit && "w-fit",
    linkDisabled,
    extra,
  );
}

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
    href,
    target,
    rel,
    ref,
    ...rest
  } = raw;
  void [_v, _s, _f, _d, _dr, _c, _t, _ad];
  return { children, type, href, target, rel, ref, rest };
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
  const className = buildClassName(variant, size, fit, raw.href !== undefined, disabled, raw.className);
  return { variant, size, disabled, fit, iconOnly, reason, title, desc, className };
}

type ButtonState = ReturnType<typeof resolveState>;
type StrippedProps = ReturnType<typeof stripCustomProps>;

function sharedAttrs(state: ButtonState) {
  return {
    "data-variant": state.variant,
    "data-size": state.size,
    "data-disabled": String(state.disabled),
    "data-fit": String(state.fit),
    className: state.className,
    ...(state.title !== undefined ? { title: state.title } : {}),
    ...(state.desc !== undefined ? { "aria-describedby": state.desc } : {}),
  };
}

function renderControl(state: ButtonState, stripped: StrippedProps): ReactElement {
  const shared = sharedAttrs(state);
  if (stripped.href !== undefined) {
    return (
      <a
        ref={stripped.ref as unknown as Ref<HTMLAnchorElement>}
        href={state.disabled ? undefined : stripped.href}
        target={stripped.target}
        rel={stripped.rel}
        aria-disabled={state.disabled || undefined}
        {...(stripped.rest as Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "target" | "rel">)}
        {...(state.disabled ? { tabIndex: -1 } : {})}
        {...shared}
      >
        {stripped.children as ReactNode}
      </a>
    );
  }
  return (
    <button
      ref={stripped.ref}
      type={stripped.type ?? "button"}
      disabled={state.disabled}
      {...(stripped.rest as Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled">)}
      {...shared}
    >
      {stripped.children as ReactNode}
    </button>
  );
}

export default function ButtonPlugin({ context, props }: UiReactComponentProps<UiButtonProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiButtonProps;
  const reasonId = useId();
  const state = resolveState(raw, reasonId);
  const stripped = stripCustomProps(raw);
  return (
    <>
      {renderControl(state, stripped)}
      {state.reason !== "" ? (
        <span id={reasonId} className={state.iconOnly ? "ui-visually-hidden" : "text-small text-muted"}>
          {state.reason}
        </span>
      ) : null}
    </>
  );
}
