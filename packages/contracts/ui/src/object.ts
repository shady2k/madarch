import type { BlockRef, FieldRule, JsonValue, ObjectLayout, ObjectRef } from "@madarch/contract-object";
export type UiLayout = ObjectLayout;
export type UiTarget = Readonly<{ kind: "page"; pageId: string } | { kind: "object"; ref: ObjectRef }>;
export type UiObjectSchema = Readonly<{
  entityType: string;
  kind: string;
  titleField: string;
  fieldRules: Readonly<Record<string, FieldRule>>;
  bodyFields: readonly Readonly<{ field: string; format: string }>[];
  acceptsBlocks: boolean;
  selfEmbed?: true;
  layout?: UiLayout;
}>;
export type UiRelation = Readonly<{ direction: "in" | "out"; key: string; target: ObjectRef; label: string }>;
export type UiBodyItem = Readonly<
  { kind: "value"; id: string; format: string; value: JsonValue } | { kind: "embed"; id: string; ref: BlockRef }
>;
export type UiObjectModel = Readonly<{
  ref: ObjectRef;
  owner: string;
  revision: number;
  schema: UiObjectSchema;
  title: string;
  properties: Readonly<Record<string, JsonValue>>;
  body: readonly UiBodyItem[];
  relations: readonly UiRelation[];
}>;
export type UiIntent = Readonly<{ kind: "open-object"; ref: ObjectRef }>;
export type UiDataRendererProps<T> = Readonly<{ value: T; onIntent: (intent: UiIntent) => void }>;
