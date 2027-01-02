import type { UiHtmlProps } from "./components.ts";
import type { ReactElement, ReactNode } from "./runtime.ts";

type UiOverlaySide = "top" | "right" | "bottom" | "left";
type UiOverlayAlign = "start" | "center" | "end";

export interface UiTooltipProps extends UiHtmlProps {
  readonly content?: string;
  readonly label?: string;
  readonly trigger?: ReactElement;
  readonly children?: ReactNode;
  readonly side?: UiOverlaySide;
  readonly align?: UiOverlayAlign;
  readonly sideOffset?: number;
  readonly delayDuration?: number;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export interface UiDropdownMenuItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly icon?: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
}

export interface UiDropdownMenuProps extends UiHtmlProps {
  readonly compact?: boolean;
  readonly label: string;
  readonly items: readonly UiDropdownMenuItem[];
  readonly value?: string;
  readonly onSelect?: (id: string) => void;
  readonly trigger?: ReactElement;
  readonly triggerLabel?: string;
  readonly testId?: string;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly labelled?: boolean;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly modal?: boolean;
  readonly align?: UiOverlayAlign;
  readonly side?: UiOverlaySide;
  readonly sideOffset?: number;
  readonly contentClassName?: string;
}
