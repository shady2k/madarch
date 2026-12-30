import type { OperationDescriptor } from "@madarch/contract-operations";
import { record } from "./helpers.ts";

export const schemaPresentation = {
  namespace: "ui.schema",
  locales: {
    en: {
      "field-createdAt": "Created",
      "field-createdBy": "Created by",
      "field-entityType": "Entity type",
      "field-id": "Record ID",
      "field-updatedAt": "Updated",
      "field-updatedBy": "Updated by",
      "field-version": "Version",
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
      "field-createdBy": "Кто создал",
      "field-entityType": "Тип сущности",
      "field-id": "ID записи",
      "field-updatedAt": "Изменено",
      "field-updatedBy": "Кто изменил",
      "field-version": "Версия",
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

export const RELATION_LABEL_KEY_RE = /^rel-([^:]+):(forward|inverse)(?::([^:]+):([^:]+))?$/;

function addRelationSources(source: UiPresentation, out: Map<string, UiPresentation | undefined>): void {
  for (const key of Object.keys(source.locales.en ?? {})) {
    if (!RELATION_LABEL_KEY_RE.test(key)) continue;
    if (!out.has(key)) out.set(key, source);
    else if (out.get(key)?.namespace !== source.namespace) out.set(key, undefined);
    out.set(`${source.namespace}/${key}`, source);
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
    readonly missing: (plugin: string, key: string, direction: UiRelationDirection) => string;
    readonly direction?: UiRelationDirection;
    readonly owner?: string;
    readonly endpoints?: readonly [string, string];
    readonly sources?: UiRelationSourceMap;
    readonly preset?: UiPresentation | undefined;
  },
): string {
  const direction = opts.direction ?? "forward";
  const key = `rel-${encodeURIComponent(type)}:${direction}`;
  const preferred = relationCandidates(key, opts);
  for (const [source, candidate] of preferred) {
    const label = lookupSource(source, candidate, lookup);
    if (label) return label;
  }
  return opts.missing(relationOwner(key, opts), key, direction);
}

function relationOwner(key: string, opts: Parameters<typeof resolveRelationLabel>[2]): string {
  return opts.owner ? `entity.${opts.owner}` : (opts.sources?.get(key)?.namespace ?? "ui.relations");
}

function relationCandidates(
  key: string,
  { owner, endpoints, sources, preset }: Parameters<typeof resolveRelationLabel>[2],
): readonly (readonly [UiPresentation | undefined, string])[] {
  const specific = endpoints && [key, ...endpoints.map(encodeURIComponent)].join(":");
  return [
    ...(specific ? [[sources?.get(specific), specific] as const] : []),
    [sources?.get(`entity.${owner ?? ""}/${key}`), key],
    [sources?.get(key), key],
    [preset, key],
  ];
}
