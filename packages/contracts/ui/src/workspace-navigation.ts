import type { WorkspaceNavigation, WorkspaceNavigationView } from "@madarch/contract-workspace-state";

export interface UiWorkspaceNavigationPageOption {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly section?: "top" | "bottom";
}

export interface UiWorkspaceNavigationViewOption extends WorkspaceNavigationView {
  readonly label: string;
  readonly group?: string;
}

export interface UiWorkspaceNavigationStatus {
  readonly tone: "success" | "error";
  readonly message: string;
}

export interface UiWorkspaceNavigationProps {
  readonly pages: readonly UiWorkspaceNavigationPageOption[];
  readonly views: readonly UiWorkspaceNavigationViewOption[];
  readonly value: WorkspaceNavigation;
  readonly pinnedViews?: readonly UiWorkspaceNavigationViewOption[];
  readonly disabled?: boolean;
  readonly dirty?: boolean;
  readonly saving?: boolean;
  readonly status?: UiWorkspaceNavigationStatus;
  readonly onChange: (next: WorkspaceNavigation) => void;
  readonly onSave: () => void;
  readonly onReset?: () => void;
}
