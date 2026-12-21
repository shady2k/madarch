import type { ReactElement, ReactNode } from "react";
import * as Modal from "@radix-ui/react-dialog";
import type { UiButtonProps, UiIconProps, UiReactComponentProps } from "@madarch/contract-ui";

interface DialogProps {
  readonly title: string;
  readonly closeLabel: string;
  readonly trigger: ReactElement;
  readonly children: ReactNode;
}

export default function Dialog({ context, props }: UiReactComponentProps<DialogProps>): ReactElement | null {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  if (!props) return null;
  return (
    <Modal.Root>
      <Modal.Trigger asChild>{props.trigger}</Modal.Trigger>
      <Modal.Portal>
        <Modal.Overlay className="fixed inset-0 wiki-modal-layer bg-[var(--surface-ground)]/75" />
        <Modal.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 wiki-modal-layer flex max-h-[90dvh] w-[94vw] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-line bg-page text-ink shadow-lg"
        >
          <header className="flex items-center justify-between gap-3 border-b border-line p-3">
            <Modal.Title className="m-0 text-body font-semibold">{props.title}</Modal.Title>
            <Modal.Close asChild>
              <Button variant="ghost" size="icon" aria-label={props.closeLabel}>
                <Icon name="x" size={16} />
              </Button>
            </Modal.Close>
          </header>
          <div className="min-h-0 overflow-auto p-3">{props.children}</div>
        </Modal.Content>
      </Modal.Portal>
    </Modal.Root>
  );
}
