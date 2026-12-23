import type { ReactElement, ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  cn,
  type UiButtonProps,
  type UiIconProps,
  type UiReactComponentProps,
  type UiSheetProps,
  type UiSheetSide,
} from "@madarch/contract-ui";

const SIDE_CLASSES: Readonly<Record<UiSheetSide, string>> = {
  left: "inset-y-0 left-0 rounded-r-[var(--radius-panel)] border-r border-line",
  right: "inset-y-0 right-0 rounded-l-[var(--radius-panel)] border-l border-line",
};

const DETAIL_CLASS =
  "inset-0 w-full max-w-full rounded-none border-0 sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(560px,_92vw)] sm:rounded-l-[var(--radius-panel)] sm:border-l sm:border-line";

function buildRootProps(raw: UiSheetProps) {
  return {
    ...(raw.open !== undefined ? { open: raw.open } : {}),
    ...(raw.defaultOpen !== undefined ? { defaultOpen: raw.defaultOpen } : {}),
    ...(raw.onOpenChange ? { onOpenChange: raw.onOpenChange } : {}),
  };
}

function resolveClose(raw: UiSheetProps) {
  const label = raw.closeLabel ?? "Close";
  return raw.showCloseLabel ? { label, size: "sm" as const, text: label } : { label, size: "icon" as const };
}

const BASE_OVERLAY = "fixed inset-0 wiki-modal-layer bg-[var(--surface-ground)]/75";
const TITLE_HEADING_CLASS = "!text-[24px] !leading-[1.25] ![font-family:var(--font-sans)]";
const titleClass = (raw: UiSheetProps): string =>
  cn("m-0 min-w-0 truncate font-semibold", raw.titleSize === "heading" ? TITLE_HEADING_CLASS : "text-body");
const SUBTLE_OVERLAY_CLASS = "sheet-overlay-subtle";
const FIXED_BODY_CLASS = "sheet-body-fixed";
const closeFocus = (raw: UiSheetProps) => (raw.onCloseAutoFocus ? { onCloseAutoFocus: raw.onCloseAutoFocus } : {});
const hasClass = (className: string | undefined, token: string): boolean =>
  className?.split(/\s+/).includes(token) ?? false;
const overlayClass = (className?: string) =>
  hasClass(className, SUBTLE_OVERLAY_CLASS) ? `${BASE_OVERLAY} md:bg-[var(--surface-ground)]/15` : BASE_OVERLAY;
const bodyClass = (className?: string) =>
  hasClass(className, FIXED_BODY_CLASS)
    ? "flex min-h-0 flex-1 flex-col overflow-hidden p-3"
    : "flex min-h-0 flex-1 flex-col overflow-y-auto p-3";

export default function SheetPlugin({ context, props }: UiReactComponentProps<UiSheetProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSheetProps;
  const side: UiSheetSide = raw.side ?? "left";
  const layoutClass = raw.variant === "detail" ? DETAIL_CLASS : cn("w-[min(280px,_82vw)]", SIDE_CLASSES[side]);
  const title = raw.title ?? "Navigation";
  const close = resolveClose(raw);
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");

  return (
    <DialogPrimitive.Root {...buildRootProps(raw)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlayClass(raw.className)} />
        <DialogPrimitive.Content
          {...closeFocus(raw)}
          className={cn(
            "sheet-drawer fixed wiki-modal-layer flex min-h-0 overflow-hidden flex-col bg-[var(--surface-menu)] text-ink shadow-[var(--nav-shadow)] outline-none",
            layoutClass,
            raw.className,
          )}
        >
          <div className="relative flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
            <DialogPrimitive.Title className={titleClass(raw)}>{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <Button variant="ghost" size={close.size} className="shrink-0" aria-label={close.label}>
                {close.text}
                <Icon name="x" size={16} />
              </Button>
            </DialogPrimitive.Close>
          </div>
          <div className={bodyClass(raw.className)}>{raw.children as ReactNode}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
