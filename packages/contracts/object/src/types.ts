export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | JsonObject;
export type JsonObject = { readonly [key: string]: JsonValue };

export interface ObjectRef {
  readonly entityKind: string;
  readonly id: string;
}

export type Region = "title" | "properties" | "body" | "relations";

export type LayoutNode =
  | { readonly kind: "region"; readonly instanceId: string; readonly region: Region }
  | {
      readonly kind: "group";
      readonly instanceId: string;
      readonly axis: "row" | "column";
      readonly children: readonly LayoutNode[];
    }
  | { readonly kind: "field"; readonly instanceId: string; readonly field: string; readonly format: string }
  | { readonly kind: "extension"; readonly instanceId: string; readonly extensionId: string };

export const OBJECT_LIST_LAYOUT = {
  version: "1.0.0",
  mode: "list",
  root: {
    kind: "group",
    instanceId: "list",
    axis: "column",
    children: [
      { kind: "region", instanceId: "list-title", region: "title" },
      { kind: "region", instanceId: "list-body", region: "body" },
    ],
  },
} as const;

export interface ObjectLayout {
  readonly version: "1.0.0";
  readonly mode?: "card" | "list";
  readonly root: LayoutNode;
}

export interface FieldRule {
  readonly recordReferences?: Readonly<Record<string, string>>;
  readonly sourceFile?: "single" | "comma-list";
  readonly type: string;
  readonly nullable?: boolean;
  readonly values?: readonly string[];
  readonly format?: string;
  readonly technical?: boolean;
  readonly internal?: true;
}

export interface BlockRef {
  readonly source: ObjectRef;
  readonly view?: ObjectRef;
}

export interface ObjectBodyField {
  readonly formatField?: string;
  readonly languageField?: string;
  readonly field: string;
  readonly format: string;
  readonly participantsField?: string;
}

export type RelationSection = "context" | "implementation" | "backlinks" | "mentions";

export interface ObjectPresentation {
  readonly version: "1.0.0";
  readonly bodyFields: readonly ObjectBodyField[];
  readonly acceptsBlocks: boolean;
  readonly relationSections?: Readonly<Record<string, RelationSection>>;
  readonly selfEmbed?: true;
  readonly navigationSourceField?: string;
  readonly layout?: ObjectLayout;
}

export interface RelationScope {
  readonly origin: ObjectRef;
  readonly key: string;
  readonly direction: "in" | "out";
}
