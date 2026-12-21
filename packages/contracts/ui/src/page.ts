export interface UiDataBinding {
  readonly operation: string;
  readonly input?: unknown;
  readonly select?: string;
}

export interface UiComponentNode {
  readonly componentId: string;
  readonly instanceId: string;
  readonly props?: Readonly<Record<string, unknown>>;
  readonly binding?: UiDataBinding;
  readonly children?: readonly UiComponentNode[];
}

export interface UiPageRoute {
  readonly prefix: string;
  readonly arity?: number;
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
}

export interface UiPageDefinition {
  readonly id: string;
  readonly title?: string;
  readonly locales?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly route?: UiPageRoute;
  readonly defaultRoute?: UiPageDefaultRule;
  readonly nav?: UiPageNavigation;
  readonly nodes: readonly UiComponentNode[];
}
