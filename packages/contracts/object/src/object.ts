import { z } from "zod";
import { key } from "./shape.ts";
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
export const version = z.literal("1.0.0");
export const objectRefSchema = z.strictObject({ entityKind: key, id: key });
export const fieldRuleSchema = z.strictObject({
  type: key,
  nullable: z.boolean().optional(),
  values: z.array(key).optional(),
  format: key.optional(),
});
export const blockRefSchema = z.strictObject({ source: objectRefSchema, view: objectRefSchema.optional() });
