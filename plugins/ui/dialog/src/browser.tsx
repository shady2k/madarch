import type { ReactElement, ReactNode } from "react";
import * as Modal from "@radix-ui/react-dialog";
import type { UiButtonProps, UiIconProps, UiReactComponentProps } from "@madarch/contract-ui";

interface DialogProps {
  readonly title: string;
  readonly closeLabel: string;
  readonly trigger: ReactElement;
  readonly children: ReactNode;
}

const CONTENT_CLASS =
  "ui-dialog fixed left-1/2 top-1/2 wiki-modal-layer flex max-h-[min(36rem,calc(100dvh-2rem))] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-line bg-[var(--surface-menu)] text-ink shadow-[var(--shadow-high)]";
const HEADER_CLASS = "relative shrink-0 border-b border-line bg-[var(--surface-soft)] py-4 pl-5 pr-14";
const BODY_CLASS = "grid min-h-0 flex-1 gap-3 overflow-y-auto overscroll-contain p-5 text-small text-secondary";

export default function Dialog({ context, props }: UiReactComponentProps<DialogProps>): ReactElement | null {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  if (!props) return null;
  return (
    <Modal.Root>
      <Modal.Trigger asChild>{props.trigger}</Modal.Trigger>
      <Modal.Portal>
        <Modal.Overlay className="fixed inset-0 wiki-modal-layer bg-[var(--surface-ground)]/75" />
        <Modal.Content aria-describedby={undefined} className={CONTENT_CLASS}>
          <header data-slot="dialog-header" className={HEADER_CLASS}>
            <Modal.Title className="m-0 min-w-0 [overflow-wrap:anywhere] text-body font-semibold leading-tight">
              {props.title}
            </Modal.Title>
            <Modal.Close asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={props.closeLabel}
                className="absolute right-3 top-3 shrink-0"
              >
                <Icon name="x" size={16} />
              </Button>
            </Modal.Close>
          </header>
          <div data-slot="dialog-body" className={BODY_CLASS}>
            {props.children}
          </div>
        </Modal.Content>
      </Modal.Portal>
    </Modal.Root>
  );
}
