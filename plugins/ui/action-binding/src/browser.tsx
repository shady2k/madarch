import type { ReactElement, ReactNode } from "react";
import {
  showToast,
  type UiActionBindingProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiComponentType,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function commandOf(raw: UiActionBindingProps): string | undefined {
  return str(raw.command) ?? str(raw.operation);
}

function isAvailable(context: UiComponentContext, raw: UiActionBindingProps): boolean {
  if (raw.show === false || raw.available === false) return false;
  const command = commandOf(raw);
  if (!command) return true;
  return context.operations.some((operation) => operation.name === command);
}

function boundClick(context: UiComponentContext, raw: UiActionBindingProps): ((event: unknown) => void) | undefined {
  const command = commandOf(raw);
  if (!command && !raw.onClick) return undefined;
  return (event) => {
    if (raw.disabled === true) return;
    if (command) {
      void context.invoke(command, raw.input ?? {}, context.signal).catch(() => {
        if (!context.signal.aborted) showToast({ variant: "alert", message: t("action-failed") });
      });
    }
    raw.onClick?.(event);
  };
}

function buttonStyle(raw: UiActionBindingProps) {
  const testId = str(raw.testId) ?? str(raw["data-testid"]);
  return {
    variant: raw.variant ?? (raw.href ? "outline" : "default"),
    size: raw.size ?? "sm",
    ...(raw.className ? { className: raw.className } : {}),
    ...(testId ? { "data-testid": testId } : {}),
  };
}

function buttonState(raw: UiActionBindingProps) {
  return {
    ...(raw.disabled === undefined ? {} : { disabled: raw.disabled }),
    ...(raw.disabledReason ? { disabledReason: raw.disabledReason } : {}),
    ...(raw.fit === undefined ? {} : { fit: raw.fit }),
    ...(raw.fullWidth === undefined ? {} : { fullWidth: raw.fullWidth }),
  };
}

function buttonLook(raw: UiActionBindingProps) {
  return {
    ...(raw.icon ? { icon: raw.icon } : {}),
    ...(raw.iconTone ? { iconTone: raw.iconTone } : {}),
    ...(raw.trailing === undefined ? {} : { trailing: raw.trailing }),
    ...(raw.title ? { title: raw.title } : {}),
  };
}

function buttonAria(raw: UiActionBindingProps) {
  return {
    ...(raw["aria-label"] ? { "aria-label": raw["aria-label"] } : {}),
    ...(raw["aria-expanded"] === undefined ? {} : { "aria-expanded": raw["aria-expanded"] }),
    ...(raw["aria-pressed"] === undefined ? {} : { "aria-pressed": raw["aria-pressed"] }),
  };
}

function buttonProps(raw: UiActionBindingProps) {
  return { ...buttonStyle(raw), ...buttonState(raw), ...buttonLook(raw), ...buttonAria(raw) };
}

function actionContent(raw: UiActionBindingProps): ReactNode {
  return (raw.children ?? raw.label) as ReactNode;
}

function BoundAction({
  context,
  Button,
  raw,
  content,
}: {
  readonly context: UiComponentContext;
  readonly Button: UiComponentType<UiButtonProps>;
  readonly raw: UiActionBindingProps;
  readonly content: ReactNode;
}): ReactElement {
  const base = buttonProps(raw);
  const onClick = boundClick(context, raw);
  if (raw.href) {
    return (
      <Button
        {...base}
        href={raw.href}
        {...(raw.target ? { target: raw.target } : {})}
        {...(raw.rel ? { rel: raw.rel } : {})}
        {...(onClick ? { onClick } : {})}
      >
        {content}
      </Button>
    );
  }
  return (
    <Button {...base} type={raw.type ?? "button"} {...(onClick ? { onClick } : {})}>
      {content}
    </Button>
  );
}

export default function ActionBindingPlugin({
  context,
  props,
}: UiReactComponentProps<UiActionBindingProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiActionBindingProps;
  if (!isAvailable(context, raw)) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return <BoundAction context={context} Button={Button} raw={raw} content={actionContent(raw)} />;
}
