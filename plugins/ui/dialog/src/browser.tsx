import type { ReactElement, ReactNode } from "react";
import * as Modal from "@radix-ui/react-dialog";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const BASE_CONTENT_CLASS =
  "ui-dialog fixed left-1/2 top-1/2 wiki-modal-layer flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-[var(--surface-menu)] text-ink shadow-[var(--shadow-high)]";
const CONTENT_CLASS = `${BASE_CONTENT_CLASS} max-h-[min(36rem,calc(100dvh-2rem))] w-[min(32rem,calc(100vw-2rem))]`;
const WIDE_CONTENT_CLASS = `${BASE_CONTENT_CLASS} max-h-[min(48rem,calc(100dvh-2rem))] w-[min(44rem,calc(100vw-2rem))]`;
const FULL_CONTENT_CLASS = `${BASE_CONTENT_CLASS} max-h-[calc(100dvh-2rem)] w-[min(92rem,calc(100vw-2rem))]`;
const FULLSCREEN_CONTENT_CLASS =
  "ui-dialog fixed inset-0 wiki-modal-layer flex h-dvh w-full flex-col overflow-hidden bg-[var(--surface-menu)] text-ink";
const PICKER_CONTENT_CLASS = `${BASE_CONTENT_CLASS} sf-dialog`;
const HEADER_CLASS =
  "flex shrink-0 items-center justify-between gap-2 border-b border-line bg-[var(--surface-soft)] pl-5 pr-3";
const BODY_CLASS = "min-h-0 flex-1 overflow-y-auto overscroll-contain text-small text-secondary";
const BODY_INNER_CLASS = "flex min-w-0 flex-col gap-3";

function rootProps(props: UiDialogProps) {
  return {
    ...(props.open !== undefined ? { open: props.open } : {}),
    ...(props.defaultOpen !== undefined ? { defaultOpen: props.defaultOpen } : {}),
    ...(props.onOpenChange ? { onOpenChange: props.onOpenChange } : {}),
  };
}

function closeButton(props: UiDialogProps) {
  const label = props.closeLabel ?? "Close";
  return props.showCloseLabel ? { label, size: "sm" as const, text: label } : { label, size: "icon" as const };
}

function DialogHeader({ context, props }: { readonly context: UiComponentContext; readonly props: UiDialogProps }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  const close = closeButton(props);
  return (
    <header data-slot="dialog-header" className={cn(HEADER_CLASS, props.size === "fullscreen" ? "py-1" : "py-4")}>
      <div className="min-w-0">
        <Modal.Title className="m-0 [overflow-wrap:anywhere] text-body font-semibold leading-tight">
          {props.title}
        </Modal.Title>
        {props.subtitle ? (
          <p data-slot="dialog-subtitle" className="m-0 mt-1 text-small text-secondary">
            {props.subtitle}
          </p>
        ) : null}
      </div>
      <Modal.Close asChild>
        <Button variant="ghost" size={close.size} aria-label={close.label} className="shrink-0">
          {close.text}
          <Icon name="x" size={16} />
        </Button>
      </Modal.Close>
    </header>
  );
}

const SIZE_CLASSES: Readonly<Record<NonNullable<UiDialogProps["size"]>, string>> = {
  default: CONTENT_CLASS,
  wide: WIDE_CONTENT_CLASS,
  full: FULL_CONTENT_CLASS,
  fullscreen: FULLSCREEN_CONTENT_CLASS,
  picker: PICKER_CONTENT_CLASS,
};

function DialogBody({ props }: { readonly props: UiDialogProps }) {
  const fullscreen = props.size === "fullscreen";
  const picker = props.size === "picker";
  const children = props.children as ReactNode;
  return (
    <div data-slot="dialog-body" className={cn(BODY_CLASS, fullscreen && "flex flex-col")}>
      {props.hideHeader ? <Modal.Title className="sr-only">{props.title}</Modal.Title> : null}
      {picker ? (
        children
      ) : (
        <div className={cn(BODY_INNER_CLASS, fullscreen ? "min-h-0 flex-1 p-2" : "p-5")}>{children}</div>
      )}
    </div>
  );
}

export default function Dialog({ context, props }: UiReactComponentProps<UiDialogProps>): ReactElement | null {
  if (!props) return null;
  const contentClass = cn(SIZE_CLASSES[props.size ?? "default"], props.className);
  return (
    <Modal.Root {...rootProps(props)}>
      {props.trigger ? <Modal.Trigger asChild>{props.trigger}</Modal.Trigger> : null}
      <Modal.Portal>
        <Modal.Overlay
          className={cn("fixed inset-0 wiki-modal-layer bg-[var(--surface-ground)]/75", props.overlayClassName)}
        />
        <Modal.Content
          {...(props.onCloseAutoFocus ? { onCloseAutoFocus: props.onCloseAutoFocus } : {})}
          aria-describedby={undefined}
          className={contentClass}
        >
          {props.hideHeader ? null : <DialogHeader context={context} props={props} />}
          <DialogBody props={props} />
        </Modal.Content>
      </Modal.Portal>
    </Modal.Root>
  );
}
