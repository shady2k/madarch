import type { UiHtmlProps } from "./components.ts";

export interface UiConfirmationPanelProps extends UiHtmlProps {
  readonly children?: unknown;
}

export interface UiPageLoadingProps extends UiHtmlProps {
  readonly label: string;
  readonly variant?: "page" | "strip";
  readonly active?: boolean;
  readonly testId?: string;
}

export interface UiOfflineActionProps extends UiHtmlProps {
  readonly offline: boolean;
  readonly reason?: string;
  readonly children?: unknown;
  readonly testId?: string;
}
