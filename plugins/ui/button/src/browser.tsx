import {
  useId,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import {
  type UiButtonProps,
  type UiButtonSize,
  type UiButtonVariant,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { buildButtonClassName, isCurrentAria } from "./styles.ts";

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
  const active = isCurrentAria(raw["aria-current"]);
  const iconOnly = size === "icon" || size === "icon-sm";
  const reason = disabled ? (raw.disabledReason ?? "") : "";
  const { title, desc } = resolveTitleAndDesc(raw, iconOnly, reason, reasonId);
  const className = buildButtonClassName({
    variant,
    size,
    fit,
    isLink: raw.href !== undefined,
    disabled,
    active,
    ...(raw.className !== undefined ? { extra: raw.className } : {}),
  });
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
