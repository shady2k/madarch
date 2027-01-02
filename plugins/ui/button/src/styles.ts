import { cn, type UiButtonProps, type UiButtonSize, type UiButtonVariant } from "@madarch/contract-ui";

const DEFAULT_RADIUS = "rounded-[var(--radius-control)]";
const LARGE_RADIUS = "rounded-[calc(var(--radius-control)_+_2px)]";

const VARIANT_CLASSES: Readonly<Record<Exclude<UiButtonVariant, "ghost">, string>> = {
  default:
    "border border-transparent bg-action-bg text-action-ink font-semibold hover:enabled:opacity-90 active:enabled:opacity-100",
  link: "border border-transparent font-medium text-secondary underline underline-offset-2 hover:enabled:text-ink",
  outline:
    "border border-[var(--border-strong)] bg-[var(--surface-card)] font-medium text-ink hover:enabled:bg-[var(--surface-hover)]",
  nav: "w-full rounded-[var(--radius-row)] border-0 no-underline",
};

const LINK_VARIANT_CLASSES: Readonly<Record<Exclude<UiButtonVariant, "ghost">, string>> = {
  default:
    "border border-transparent bg-action-bg text-action-ink font-semibold no-underline hover:opacity-90 active:opacity-100",
  link: "border border-transparent font-medium text-secondary underline underline-offset-2 hover:text-ink",
  outline:
    "border border-[var(--border-strong)] bg-[var(--surface-card)] font-medium text-ink no-underline hover:bg-[var(--surface-hover)]",
  nav: "w-full rounded-[var(--radius-row)] border-0 no-underline",
};

const SIZE_CLASSES: Readonly<Record<UiButtonSize, string>> = {
  default: "h-7 px-3 text-small",
  sm: "h-7 px-2 text-small",
  lg: "h-12 px-4 !text-[16px] !font-semibold",
  field: "h-[var(--control-page)] px-3 text-small",
  content: "h-auto p-0 text-left text-small",
  icon: "size-7 p-0",
  "icon-sm": "size-6 p-0",
};

const NAV_SIZE_CLASSES: Readonly<Record<UiButtonSize, string>> = {
  default: "h-auto px-[10px] py-[9px] text-left text-small font-normal",
  sm: "h-auto px-[10px] py-[7px] text-left text-small",
  lg: "h-auto px-[10px] py-[9px] text-left !text-[16px] font-normal",
  field: "h-auto px-[10px] py-[9px] text-left text-small",
  content: "h-auto px-[10px] py-[7px] text-left text-small",
  icon: "size-7 p-0",
  "icon-sm": "size-6 p-0",
};

const BASE_BUTTON =
  "ui-button cursor-pointer outline-none transition-[color,background-color,border-color,box-shadow,opacity] duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-page disabled:pointer-events-none disabled:opacity-50";

const DISPLAY_TOKENS = new Set(["grid", "inline-grid", "block", "inline-block", "flex", "inline-flex"]);

export function isCurrentAria(value: UiButtonProps["aria-current"]): boolean {
  return value !== undefined && value !== false && value !== "false";
}

function layoutClasses(variant: UiButtonVariant, size: UiButtonSize, className?: string): string {
  if (variant === "nav") return "flex items-center justify-start gap-2.5";
  if (size !== "content") return "inline-flex items-center justify-center gap-2";
  const hasDisplay = (className ?? "").split(/\s+/).some((tok) => DISPLAY_TOKENS.has(tok));
  return hasDisplay ? "" : "inline-flex items-center justify-start gap-2";
}

function ghostClasses(isLink: boolean, active: boolean): string {
  const base = cn("border border-transparent font-medium text-secondary", isLink && "no-underline");
  if (active) return base;
  return cn(
    base,
    isLink
      ? "hover:bg-[var(--surface-hover)] hover:text-ink"
      : "hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink",
  );
}

function navStateClasses(size: UiButtonSize, active: boolean, disabled: boolean): string {
  if (active) return cn("bg-[var(--surface-active)] text-ink", size === "sm" ? "font-[550]" : "font-normal");
  return cn("font-normal text-secondary", !disabled && "hover:bg-[var(--surface-hover)] hover:text-ink");
}

const LINK_UNDERLINE_CLASSES = {
  always: "underline underline-offset-2",
  hover: "no-underline hover:underline hover:underline-offset-2",
  none: "no-underline",
} as const;

function variantClasses(
  variant: UiButtonVariant,
  isLink: boolean,
  active: boolean,
  underline: "always" | "hover" | "none",
): string {
  if (variant === "ghost") return ghostClasses(isLink, active);
  const base = (isLink ? LINK_VARIANT_CLASSES : VARIANT_CLASSES)[variant];
  if (variant !== "link" || underline === "always") return base;
  return cn(
    base
      .split(" ")
      .filter((tok) => tok !== "underline" && tok !== "underline-offset-2")
      .join(" "),
    LINK_UNDERLINE_CLASSES[underline],
  );
}

function sizeClasses(variant: UiButtonVariant, size: UiButtonSize): string {
  return variant === "nav" ? NAV_SIZE_CLASSES[size] : SIZE_CLASSES[size];
}

function navClasses(variant: UiButtonVariant, size: UiButtonSize, active: boolean, disabled: boolean): string | false {
  return variant === "nav" ? navStateClasses(size, active, disabled) : false;
}

function radiusClasses(variant: UiButtonVariant, size: UiButtonSize): string {
  if (variant === "nav") return "rounded-[var(--radius-row)]";
  return size === "lg" ? LARGE_RADIUS : DEFAULT_RADIUS;
}

function focusOffsetClasses(size: UiButtonSize): string {
  return size === "lg" ? "focus-visible:ring-offset-4" : "focus-visible:ring-offset-2";
}

function widthClasses(fit: boolean, fullWidth: boolean): string | false {
  if (fullWidth) return "w-full";
  return fit && "w-fit";
}

interface ButtonClassInput {
  readonly variant: UiButtonVariant;
  readonly size: UiButtonSize;
  readonly underline?: "always" | "hover" | "none";
  readonly fit: boolean;
  readonly fullWidth: boolean;
  readonly selectable?: boolean;
  readonly isLink: boolean;
  readonly disabled: boolean;
  readonly active: boolean;
  readonly extra?: string;
}

export function buildButtonClassName(input: ButtonClassInput): string {
  const {
    variant,
    size,
    underline = "always",
    fit,
    fullWidth,
    selectable = false,
    isLink,
    disabled,
    active,
    extra,
  } = input;
  const linkDisabled = isLink && disabled ? "pointer-events-none opacity-50" : false;
  return cn(
    BASE_BUTTON,
    selectable ? "select-text" : "select-none",
    layoutClasses(variant, size, extra),
    radiusClasses(variant, size),
    variantClasses(variant, isLink, active, underline),
    navClasses(variant, size, active, disabled),
    sizeClasses(variant, size),
    focusOffsetClasses(size),
    widthClasses(fit, fullWidth),
    linkDisabled,
    extra,
  );
}
