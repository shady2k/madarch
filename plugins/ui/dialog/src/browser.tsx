import type { ReactElement, ReactNode } from "react";
import * as Modal from "@radix-ui/react-dialog";
import {
  cn,
  type UiButtonProps,
  type UiDialogProps,
  type UiIconProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const BASE_CONTENT_CLASS =
  "ui-dialog fixed left-1/2 top-1/2 wiki-modal-layer flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-[var(--surface-menu)] text-ink shadow-[var(--shadow-high)]";
const CONTENT_CLASS = `${BASE_CONTENT_CLASS} max-h-[min(36rem,calc(100dvh-2rem))] w-[min(32rem,calc(100vw-2rem))]`;
const WIDE_CONTENT_CLASS = `${BASE_CONTENT_CLASS} max-h-[min(48rem,calc(100dvh-2rem))] w-[min(44rem,calc(100vw-2rem))]`;
const HEADER_CLASS =
  "flex shrink-0 items-center justify-between gap-2 border-b border-line bg-[var(--surface-soft)] py-4 pl-5 pr-3";
const BODY_CLASS = "grid min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain p-5 text-small text-secondary";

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

export default function Dialog({ context, props }: UiReactComponentProps<UiDialogProps>): ReactElement | null {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  if (!props) return null;
  const trigger = props.trigger;
  const close = closeButton(props);
  const contentClass = cn(props.size === "wide" ? WIDE_CONTENT_CLASS : CONTENT_CLASS, props.className);
  return (
    <Modal.Root {...rootProps(props)}>
      {trigger ? <Modal.Trigger asChild>{trigger}</Modal.Trigger> : null}
      <Modal.Portal>
        <Modal.Overlay className="fixed inset-0 wiki-modal-layer bg-[var(--surface-ground)]/75" />
        <Modal.Content
          {...(props.onCloseAutoFocus ? { onCloseAutoFocus: props.onCloseAutoFocus } : {})}
          aria-describedby={undefined}
          className={contentClass}
        >
          <header data-slot="dialog-header" className={HEADER_CLASS}>
            <Modal.Title className="m-0 min-w-0 [overflow-wrap:anywhere] text-body font-semibold leading-tight">
              {props.title}
            </Modal.Title>
            <Modal.Close asChild>
              <Button variant="ghost" size={close.size} aria-label={close.label} className="shrink-0">
                {close.text}
                <Icon name="x" size={16} />
              </Button>
            </Modal.Close>
          </header>
          <div data-slot="dialog-body" className={BODY_CLASS}>
            {props.children as ReactNode}
          </div>
        </Modal.Content>
      </Modal.Portal>
    </Modal.Root>
  );
}
