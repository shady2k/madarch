import type { WorkspaceNavigation } from "@madarch/contract-workspace-state";
import type { ViewSpec } from "@madarch/contract-object";
import type { UiProfileNodeProps } from "./profile-bindings.ts";

export interface UiNavigationView {
  readonly key: string;
  readonly labelKey: string;
  readonly settings: ViewSpec;
}

export interface UiCollectionBinding {
  readonly navigation?: {
    readonly pageId?: string;
    readonly views?: readonly UiNavigationView[];
    readonly searchGroup?: { readonly key: string; readonly labelKey: string };
  };
}

export interface UiDataBinding {
  readonly operation: string;
  readonly input?: unknown;
  readonly select?: string;
}

export interface UiComponentNode {
  readonly componentId: string;
  readonly instanceId: string;
  readonly props?: Readonly<Record<string, unknown>> & UiProfileNodeProps;
  readonly binding?: UiDataBinding;
  readonly children?: readonly UiComponentNode[];
}

export interface UiPageRoute {
  readonly prefix: string;
}

export interface UiPageDefaultRule {
  readonly priority?: number;
  readonly when?: {
    readonly operation: string;
    readonly input?: unknown;
    readonly select?: string;
    readonly exists?: boolean;
  };
}

export interface UiPageNavigation {
  readonly icon?: string;
  readonly section?: "top" | "bottom";
  readonly anyOperation?: readonly string[];
  readonly hidden?: boolean;
  /** Optional component ID that replaces `nav.sidebar` in `ui.shell` while this page is active. */
  readonly sidebar?: string;
}

export interface UiPageDefinition {
  readonly id: string;
  readonly title?: string;
  readonly locales?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly route?: UiPageRoute;
  readonly defaultRoute?: UiPageDefaultRule;
  readonly nav?: UiPageNavigation;
  readonly objectCard?: Readonly<{ defaultTab?: string }>;
  readonly requiresAll?: readonly string[];
  readonly nodes: readonly UiComponentNode[];
}

export type UiObjectExtension = Readonly<{
  entityKind: string;
  label: string;
  locales?: UiPageDefinition["locales"];
  order?: number;
  requiresAll: readonly string[];
  node: UiComponentNode;
}> &
  (Readonly<{ kind: "tab"; defaultPriority?: number }> | Readonly<{ kind: "action" }> | Readonly<{ kind: "block" }>);

export interface UiObjectCardContext {
  readonly entityKind: string;
  readonly id: string;
  readonly revision?: number;
  readonly availableOperations: readonly string[];
  readonly reload: () => void;
}

export interface UiNavPage {
  readonly pageId: string;
  readonly href: string;
  readonly page: UiPageDefinition;
}

export interface UiNavigationSnapshot {
  readonly workspaceId: string;
  readonly principalId: string;
  readonly navigation: WorkspaceNavigation | null;
}
