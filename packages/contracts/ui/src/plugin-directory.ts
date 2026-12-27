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
  /** Show blocking dependency details only after attempting to toggle the switch. */
  readonly detailsOnRequest?: boolean;
  /** Render switch details in normal document flow inside a parent grid instead of a floating box. */
  readonly detailsInline?: boolean;
  /** Optional class name forwarded to the switch toggle button. */
  readonly toggleClassName?: string;
  /** Optional class name forwarded to the details container. */
  readonly detailsClassName?: string;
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
  /** Trailing fixed-axis control such as pinning, shown before the switch. */
  readonly pin?: unknown;
  readonly testId?: string;
}

export interface UiPluginDirectoryProps {
  readonly groups: readonly {
    readonly id: string;
    readonly title?: string;
    readonly items: readonly UiPluginDirectoryItem[];
  }[];
  readonly mode?: "plugins" | "selection";
  readonly disabled?: boolean;
  readonly selected?: readonly string[];
  readonly onToggle?: (id: string) => void;
  readonly onSelectAll?: (ids: readonly string[]) => void;
  readonly onClearSelection?: () => void;
  readonly onChange?: (id: string, enabled: boolean) => void;
  readonly controls?: unknown;
  /** Column heading for item.meta on wide rows. */
  readonly metaLabel?: string;
  /** Optional column headings for wide table rows. */
  readonly columns?: {
    readonly type?: string;
    readonly description?: string;
    readonly meta?: string;
    readonly enabled?: string;
  };
  /** Hide inline info (i) buttons on directory rows. */
  readonly hideAbout?: boolean;
  /** Suppress permanent underlines on row title links (underline on hover). */
  readonly plainLinks?: boolean;
  /** Forward detailsOnRequest to each row's ui.plugin-switch. */
  readonly detailsOnRequest?: boolean;
  readonly emptyMessage?: string;
}
