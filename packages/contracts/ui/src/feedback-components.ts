import type { ReactNode } from "./runtime.ts";
import type { UiHtmlProps } from "./components.ts";

export interface UiConfirmationPanelProps extends UiHtmlProps {
  readonly children?: ReactNode;
}

export interface UiPageLoadingProps extends UiHtmlProps {
  readonly label: string;
  readonly variant?: "strip";
  readonly active?: boolean;
  readonly testId?: string;
}

export interface UiOfflineActionProps extends UiHtmlProps {
  readonly offline: boolean;
  readonly reason?: string;
  readonly children?: ReactNode;
  readonly testId?: string;
}
