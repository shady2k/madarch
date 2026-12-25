/** A dependency plan supplied by the caller, with stable IDs across updates. */
export interface UiDependencyNode {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly unit: string;
  readonly pluginId: string;
  readonly pluginName: string;
  readonly dependsOn: readonly string[];
  readonly parentId?: string;
  readonly reason: "selected" | "dependency" | "gap" | "split";
  readonly status: "pending" | "waiting" | "running" | "done" | "skipped" | "failed";
  readonly summary?: string;
  readonly error?: string;
  readonly skipReason?: string;
  readonly counters: Readonly<Record<string, number>>;
}

export interface UiDependencyViewProps {
  readonly nodes: readonly UiDependencyNode[];
  /** Diagram on desktop and list on mobile until the user switches views. */
  readonly defaultView: "responsive";
}
