export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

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

export interface ObjectLayout {
  readonly version: "1.0.0";
  readonly root: LayoutNode;
}

export interface FieldRule {
  readonly type: string;
  readonly nullable?: boolean;
  readonly values?: readonly string[];
  readonly format?: string;
  readonly technical?: boolean;
}

export interface BlockRef {
  readonly source: ObjectRef;
  readonly view?: ObjectRef;
}

export interface ObjectBodyField {
  readonly field: string;
  readonly format: string;
}

export interface ObjectPresentation {
  readonly version: "1.0.0";
  readonly bodyFields: readonly ObjectBodyField[];
  readonly acceptsBlocks: boolean;
  readonly selfEmbed?: true;
  readonly navigationSourceField?: string;
  readonly layout?: ObjectLayout;
}

export interface RelationScope {
  readonly origin: ObjectRef;
  readonly key: string;
  readonly direction: "in" | "out";
}
