import { createElement, type ReactElement, type ReactNode } from "react";
import type { UiReactComponentProps, UiSheetProps } from "@madarch/contract-ui";
import { Sheet, SheetContent } from "@madarch/ui-primitives";

function buildRootProps(raw: UiSheetProps) {
  return {
    ...(raw.open !== undefined ? { open: raw.open } : {}),
    ...(raw.defaultOpen !== undefined ? { defaultOpen: raw.defaultOpen } : {}),
    ...(raw.onOpenChange ? { onOpenChange: raw.onOpenChange } : {}),
  };
}

function buildContentProps(raw: UiSheetProps) {
  return {
    ...(raw.side ? { side: raw.side } : {}),
    ...(raw.title !== undefined ? { title: raw.title } : {}),
    ...(raw.closeLabel !== undefined ? { closeLabel: raw.closeLabel } : {}),
    ...(raw.className !== undefined ? { className: raw.className } : {}),
  };
}

export default function SheetPlugin({ context, props }: UiReactComponentProps<UiSheetProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSheetProps;
  return createElement(
    Sheet,
    buildRootProps(raw),
    createElement(SheetContent, buildContentProps(raw), raw.children as ReactNode),
  );
}
