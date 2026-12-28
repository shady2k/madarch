import {
  useId,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  type UiButtonProps,
  type UiButtonSize,
  type UiIconProps,
  type UiInputProps,
  type UiButtonVariant,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { buildButtonClassName, isCurrentAria } from "./styles.ts";

function stripCustomProps(raw: UiButtonProps) {
  const {
    copyValue: _copy,
    variant: _v,
    size: _s,
    underline: _u,
    fit: _f,
    fullWidth: _fw,
    selectable: _sel,
    icon: _icon,
    iconTone: _iconTone,
    trailing: _trailing,
    disabled: _d,
    disabledReason: _dr,
    className: _c,
    title: _t,
    "aria-describedby": _ad,
    children,
    type,
    href: _href,
    target,
    rel,
    ref: _ref,
    ...rest
  } = raw;
  void [_copy, _v, _s, _u, _f, _fw, _sel, _icon, _iconTone, _trailing, _d, _dr, _c, _t, _ad, _href, _ref];
  return { children, type, target, rel, rest };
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
  const fullWidth = Boolean(raw.fullWidth);
  const active = isCurrentAria(raw["aria-current"]);
  const iconOnly = size === "icon" || size === "icon-sm";
  const reason = disabled ? (raw.disabledReason ?? "") : "";
  const { title, desc } = resolveTitleAndDesc(raw, iconOnly, reason, reasonId);
  const className = buildButtonClassName({
    variant,
    size,
    ...(raw.underline !== undefined ? { underline: raw.underline } : {}),
    fit,
    fullWidth,
    selectable: Boolean(raw.selectable),
    isLink: raw.href !== undefined,
    disabled,
    active,
    ...(raw.className !== undefined ? { extra: raw.className } : {}),
  });
  return { variant, size, disabled, fit, fullWidth, iconOnly, reason, title, desc, className };
}

type ButtonState = ReturnType<typeof resolveState>;
type StrippedProps = ReturnType<typeof stripCustomProps>;

function sharedAttrs(state: ButtonState) {
  return {
    "data-variant": state.variant,
    "data-size": state.size,
    "data-disabled": String(state.disabled),
    "data-fit": String(state.fit),
    "data-full-width": String(state.fullWidth),
    className: state.className,
    ...(state.title !== undefined ? { title: state.title } : {}),
    ...(state.desc !== undefined ? { "aria-describedby": state.desc } : {}),
  };
}

function renderControl(
  context: UiReactComponentProps<UiButtonProps>["context"],
  state: ButtonState,
  stripped: StrippedProps,
  raw: UiButtonProps,
): ReactElement {
  const shared = sharedAttrs(state);
  const content = renderButtonChildren(context, raw, stripped.children);
  if (raw.href !== undefined) {
    return (
      <a
        ref={raw.ref}
        href={state.disabled ? undefined : raw.href}
        target={stripped.target}
        rel={stripped.rel}
        aria-disabled={state.disabled || undefined}
        {...(stripped.rest as Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "target" | "rel">)}
        {...(state.disabled ? { tabIndex: -1 } : {})}
        {...shared}
      >
        {content}
      </a>
    );
  }
  return (
    <button
      ref={raw.ref}
      type={stripped.type ?? "button"}
      disabled={state.disabled}
      {...(stripped.rest as Omit<ButtonHTMLAttributes<HTMLButtonElement>, "disabled">)}
      {...shared}
    >
      {content}
    </button>
  );
}

function renderButtonChildren(
  context: UiReactComponentProps<UiButtonProps>["context"],
  raw: UiButtonProps,
  children: unknown,
): ReactNode {
  if (raw.icon === undefined) return children as ReactNode;
  const Icon = context.component<UiIconProps>("ui.icon");
  const iconClass = raw.iconTone === "default" ? "shrink-0" : "shrink-0 text-muted";
  return (
    <>
      <Icon name={raw.icon} size={16} className={iconClass} />
      <span className="min-w-0 flex-1 truncate">{children as ReactNode}</span>
      {raw.trailing as ReactNode}
    </>
  );
}

async function writeClipboard(value: string, field: HTMLInputElement | null): Promise<boolean> {
  const clipboard = (navigator as { readonly clipboard?: Clipboard }).clipboard;
  if (clipboard) {
    try {
      await clipboard.writeText(value);
      return true;
    } catch {
      // Plain HTTP or denied Clipboard API: try selection-based copy.
    }
  }
  return field !== null && copySelection(field);
}

function copySelection(field: HTMLInputElement): boolean {
  const focused = document.activeElement;
  const legacy: { execCommand?: (command: "copy") => boolean } = document;
  try {
    field.select();
    return legacy.execCommand?.("copy") ?? false;
  } catch {
    return false;
  } finally {
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

function CopyButton({
  context,
  raw,
}: {
  readonly context: UiReactComponentProps<UiButtonProps>["context"];
  readonly raw: UiButtonProps & { readonly copyValue: string };
}): ReactElement {
  const reasonId = useId();
  const [copied, setCopied] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const Icon = context.component<UiIconProps>("ui.icon");
  const glyph = <Icon name={copied === raw.copyValue ? "check" : "copy"} size={12} />;
  const children =
    raw.children === undefined ? (
      glyph
    ) : (
      <>
        {glyph}
        <span>{raw.children as ReactNode}</span>
      </>
    );
  const { icon: _icon, ...base } = raw;
  void _icon;
  const props = {
    ...base,
    children,
    onClick: () => {
      void writeClipboard(raw.copyValue, field.current).then((ok) => {
        setCopied(ok ? raw.copyValue : undefined);
      });
    },
  };
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <>
      {renderControl(context, resolveState(props, reasonId), stripCustomProps(props), props)}
      <Input ref={field} className="ui-visually-hidden" aria-hidden tabIndex={-1} value={raw.copyValue} readOnly />
    </>
  );
}

export default function ButtonPlugin({ context, props }: UiReactComponentProps<UiButtonProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiButtonProps;
  const reasonId = useId();
  if (raw.copyValue !== undefined) return <CopyButton context={context} raw={{ ...raw, copyValue: raw.copyValue }} />;
  const state = resolveState(raw, reasonId);
  const stripped = stripCustomProps(raw);
  return (
    <>
      {renderControl(context, state, stripped, raw)}
      {state.reason !== "" ? (
        <span id={reasonId} className={state.iconOnly ? "ui-visually-hidden" : "text-small text-muted"}>
          {state.reason}
        </span>
      ) : null}
    </>
  );
}
