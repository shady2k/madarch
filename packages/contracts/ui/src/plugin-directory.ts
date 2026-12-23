export interface UiPluginDependency {
  readonly id: string;
  readonly label: string;
  /** Public contract names@versions that the dependency would lose. */
  readonly contracts?: readonly string[];
}

export type UiPluginSwitchState =
  | { readonly status: "enabled" | "disabled" }
  | { readonly status: "locked"; readonly enabled: boolean; readonly reason: string }
  | { readonly status: "pending"; readonly enabled: boolean };

export interface UiPluginSwitchProps {
  readonly label: string;
  readonly state: UiPluginSwitchState;
  readonly onChange: (enabled: boolean) => void;
  readonly dependenciesToEnable?: readonly UiPluginDependency[];
  readonly dependents?: {
    readonly mode: "blocking" | "warning";
    readonly plugins: readonly UiPluginDependency[];
  };
  /** Ask before disabling a type and explain that its records and relations are retained. */
  readonly retainsRecords?: boolean;
}

export interface UiPluginDirectoryItem extends Omit<UiPluginSwitchProps, "label" | "onChange" | "state"> {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly icon?: string;
  readonly href?: string;
  readonly aboutHref?: string;
  readonly onAbout?: (trigger: HTMLButtonElement) => void;
  readonly state?: UiPluginSwitchState;
  readonly meta?: unknown;
  readonly testId?: string;
}

export type UiPluginDirectoryMode = "plugins" | "selection";

export interface UiPluginDirectoryProps {
  readonly groups: readonly {
    readonly id: string;
    readonly title?: string;
    readonly items: readonly UiPluginDirectoryItem[];
  }[];
  readonly mode?: UiPluginDirectoryMode;
  readonly selected?: readonly string[];
  readonly onToggle?: (id: string) => void;
  readonly onSelectAll?: (ids: readonly string[]) => void;
  readonly onClearSelection?: () => void;
  readonly onChange?: (id: string, enabled: boolean) => void;
  readonly controls?: unknown;
  readonly emptyMessage?: string;
}
