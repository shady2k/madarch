import { forwardRef, useId, type ButtonHTMLAttributes, type ReactElement } from "react";
import { spaceClasses, type SpaceAround } from "./spacing.ts";
import { cn } from "./utils.ts";

type ButtonVariant = "default" | "ghost" | "link" | "outline";
type ButtonSize = keyof typeof sizeClasses;

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  space?: SpaceAround;
  fit?: boolean;
  "data-testid"?: string;
} & ({ disabled?: false; disabledReason?: string } | { disabled: boolean | undefined; disabledReason: string });

const variantClasses: Record<ButtonVariant, string> = {
  default:
    "border border-transparent bg-[var(--action-bg)] text-[var(--action-ink)] font-semibold hover:enabled:opacity-90 active:enabled:opacity-100",
  ghost: "border border-transparent text-secondary hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink",
  link: "border border-transparent text-secondary underline underline-offset-2 hover:enabled:text-ink",
  outline:
    "border border-[var(--border-strong)] bg-[var(--surface-card)] text-ink hover:enabled:bg-[var(--surface-hover)]",
};

const sizeClasses = {
  default: "h-7 px-3 text-small",
  sm: "h-7 px-2 text-small",
  content: "h-auto p-0 text-left text-small",
  icon: "size-7",
  "icon-sm": "size-6",
};

const BASE_BUTTON =
  "ui-button inline-flex select-none items-center justify-center gap-2 rounded-[var(--radius-control)] outline-none transition-[color,background-color,border-color,box-shadow,opacity] duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:pointer-events-none disabled:opacity-50";

function buttonTitle(iconOnly: boolean, title: string | undefined, reason: string): string | undefined {
  return iconOnly && title === undefined && reason !== "" ? reason : title;
}

function buttonMeta(raw: ButtonProps, reasonId: string) {
  const variant = raw.variant ?? "ghost";
  const size = raw.size ?? "icon";
  const iconOnly = size === "icon" || size === "icon-sm";
  const reason = raw.disabled === true ? raw.disabledReason : "";
  const title = buttonTitle(iconOnly, raw.title, reason);
  const desc = reason !== "" ? [raw["aria-describedby"], reasonId].filter(Boolean).join(" ") : raw["aria-describedby"];
  const className = cn(
    BASE_BUTTON,
    variantClasses[variant],
    sizeClasses[size],
    spaceClasses(raw.space),
    raw.fit && "w-fit",
    raw.className,
  );
  return { iconOnly, reason, title, desc, className };
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(rawProps, ref): ReactElement {
  const {
    className: _c,
    variant: _v,
    size: _s,
    space: _sp,
    fit: _f,
    disabled,
    disabledReason: _dr,
    title: _t,
    "aria-describedby": _ad,
    ...props
  } = rawProps;
  void [_c, _v, _s, _sp, _f, _dr, _t, _ad];
  const reasonId = useId();
  const meta = buttonMeta(rawProps, reasonId);
  const extras = {
    ...(meta.title !== undefined ? { title: meta.title } : {}),
    ...(disabled !== undefined ? { disabled } : {}),
    ...(meta.desc !== undefined ? { "aria-describedby": meta.desc } : {}),
  };
  return (
    <>
      <button ref={ref} className={meta.className} {...props} {...extras} />
      {meta.reason !== "" ? (
        <span id={reasonId} className={meta.iconOnly ? "ui-visually-hidden" : "text-small text-muted"}>
          {meta.reason}
        </span>
      ) : null}
    </>
  );
});
