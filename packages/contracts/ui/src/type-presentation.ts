import type { OperationDescriptor } from "@madarch/contract-operations";
import { record } from "./helpers.ts";

export const schemaPresentation = {
  namespace: "ui.schema",
  locales: {
    en: {
      "field-createdAt": "Created",
      "field-entityType": "Entity type",
      "field-id": "ID",
      "field-updatedAt": "Updated",
      "field-updatedBy": "Updated by",
      "field-version": "Version",
      "rel-contains:forward": "Contains",
      "rel-contains:inverse": "Incoming: Contains",
      "rel-dependsOn:forward": "Depends on",
      "rel-dependsOn:inverse": "Incoming: Depends on",
      "rel-partOf:forward": "Part of",
      "rel-partOf:inverse": "Incoming: Part of",
      "type-bigint": "Number",
      "type-boolean": "Boolean",
      "type-date": "Date",
      "type-enum": "Choice",
      "type-git-remote": "Text",
      "type-integer": "Number",
      "type-json": "JSON",
      "type-markdown": "Text",
      "type-number": "Number",
      "type-path": "Path",
      "type-text": "Text",
      "type-text-list": "List",
      "type-timestamp": "Date",
      "type-value-set-value": "Choice",
    },
    ru: {
      "field-createdAt": "Создано",
      "field-entityType": "Тип сущности",
      "field-id": "ID",
      "field-updatedAt": "Обновлено",
      "field-updatedBy": "Обновил",
      "field-version": "Версия",
      "rel-contains:forward": "Содержит",
      "rel-contains:inverse": "Входящая: Содержит",
      "rel-dependsOn:forward": "Зависит от",
      "rel-dependsOn:inverse": "Входящая: Зависит от",
      "rel-partOf:forward": "Часть",
      "rel-partOf:inverse": "Входящая: Часть",
      "type-bigint": "Число",
      "type-boolean": "Логическое",
      "type-date": "Дата",
      "type-enum": "Выбор",
      "type-git-remote": "Текст",
      "type-integer": "Число",
      "type-json": "JSON",
      "type-markdown": "Текст",
      "type-number": "Число",
      "type-path": "Путь",
      "type-text": "Текст",
      "type-text-list": "Список",
      "type-timestamp": "Дата",
      "type-value-set-value": "Выбор",
    },
  },
} as const;

export interface UiPresentation {
  readonly namespace: string;
  readonly locales: Readonly<Record<string, Readonly<Record<string, string>>>>;
}
export type UiRelationDirection = "forward" | "inverse";
export type UiRelationSourceMap = ReadonlyMap<string, UiPresentation | undefined>;

export function readPresentation(raw: unknown): UiPresentation | undefined {
  const obj = record(raw);
  const locales = record(obj?.locales);
  if (typeof obj?.namespace !== "string" || !locales || !record(locales.en)) return undefined;
  return { namespace: obj.namespace, locales: locales as UiPresentation["locales"] };
}

export function ownerPresentation(op: Pick<OperationDescriptor, "owner" | "collection">): UiPresentation | undefined {
  return op.collection?.locales ? { namespace: `entity.${op.owner}`, locales: op.collection.locales } : undefined;
}

function addRelationSources(source: UiPresentation, out: Map<string, UiPresentation | undefined>): void {
  for (const key of Object.keys(source.locales.en ?? {})) {
    if (!/^rel-[^:]+:(forward|inverse)(:[^:]+:[^:]+)?$/.test(key)) continue;
    if (!out.has(key)) out.set(key, source);
    else if (out.get(key)?.namespace !== source.namespace) out.set(key, undefined);
  }
}

export function relationSources(
  operations: readonly Pick<OperationDescriptor, "owner" | "collection">[],
): UiRelationSourceMap {
  const out = new Map<string, UiPresentation | undefined>();
  for (const op of operations) {
    const source = ownerPresentation(op);
    if (source) addRelationSources(source, out);
  }
  return out;
}

const lookupSource = (
  source: UiPresentation | undefined,
  key: string,
  lookup: (source: UiPresentation, key: string) => string | undefined,
): string | undefined => (source ? lookup(source, key) : undefined);

export function resolveRelationLabel(
  type: string,
  lookup: (source: UiPresentation, key: string) => string | undefined,
  opts: {
    readonly direction?: UiRelationDirection;
    readonly endpoints?: readonly [string, string];
    readonly sources?: UiRelationSourceMap;
    readonly preset?: UiPresentation | undefined;
  } = {},
): string {
  const key = `rel-${encodeURIComponent(type)}:${opts.direction ?? "forward"}`;
  const keys = opts.endpoints ? [[key, ...opts.endpoints.map(encodeURIComponent)].join(":"), key] : [key];
  const owner = keys.map((k) => lookupSource(opts.sources?.get(k), k, lookup)).find((v) => v !== undefined);
  return owner ?? lookupSource(opts.preset, key, lookup) ?? lookup(schemaPresentation, key) ?? type;
}
