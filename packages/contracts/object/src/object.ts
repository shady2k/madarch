import { array, key, oneOf, schema, shape } from "./shape.ts";
export type ObjectRef = Readonly<{ entityKind: string; id: string }>;
export type FieldRule = Readonly<{ type: string; nullable?: boolean; values?: readonly string[]; format?: string }>;
export type BlockRef = Readonly<{ source: ObjectRef; view?: ObjectRef }>;
export type Region = "title" | "properties" | "body" | "relations";
export type LayoutNode = Readonly<{ instanceId: string }> &
  Readonly<
    | { kind: "region"; region: Region }
    | { kind: "group"; axis: "row" | "column"; children: readonly LayoutNode[] }
    | { kind: "field"; field: string; format: string }
    | { kind: "extension"; extensionId: string }
  >;
export type ObjectLayout = Readonly<{ version: "1.0.0"; root: LayoutNode }>;
export type Scalar = string | number | boolean | null;
export type JsonValue = Scalar | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export const version = oneOf("1.0.0");
export const isRef = (raw: unknown): raw is ObjectRef => shape(raw, { entityKind: key, id: key });
export const objectRefSchema = schema(isRef);
export const fieldRuleSchema = schema((raw): raw is FieldRule =>
  shape(
    raw,
    {
      type: key,
      nullable: (v) => typeof v === "boolean",
      values: array(key),
      format: key,
    },
    ["nullable", "values", "format"],
  ),
);
export const blockRefSchema = schema((raw): raw is BlockRef => shape(raw, { source: isRef, view: isRef }, ["view"]));
