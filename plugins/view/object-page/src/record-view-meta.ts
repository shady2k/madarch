import { enumLabel } from "@madarch/contract-i18n";
import type { UiComponentContext } from "@madarch/contract-ui";
import type { ParsedEditSchema } from "./schema-edit.ts";
import { objectTitle, type Detail } from "./sections.tsx";
import type { LoadedObject, ResolvedObject } from "./use-object.ts";

export interface BodyProps {
  readonly context: UiComponentContext;
  readonly target: ResolvedObject;
  readonly detail: Detail;
  readonly loaded: LoadedObject;
  readonly schema: ParsedEditSchema | null;
  readonly onChanged: () => void;
  readonly revision: number;
}

const readText = (entity: Readonly<Record<string, unknown>>, field?: string): string | undefined => {
  const raw = field ? entity[field] : undefined;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
};

const DIAGRAM_FORMATS = new Set(["mermaid", "sequence"]);

function isLeadFormat(format: string | undefined): boolean {
  return !format || !DIAGRAM_FORMATS.has(format);
}

function readLead(
  target: ResolvedObject,
  entity: Readonly<Record<string, unknown>>,
  title: string,
): { leadField?: string; leadText?: string; leadFormat?: string } {
  const field = target.metadata.summaryField;
  if (!field || field === target.metadata.titleField) return {};
  const format = target.metadata.fields?.[field];
  const value = isLeadFormat(format) ? readText(entity, field) : undefined;
  if (!value || value === title.trim()) return {};
  return { leadField: field, leadText: value, ...(format ? { leadFormat: format } : {}) };
}

function buildSkip(
  target: ResolvedObject,
  detail: Detail,
  entity: Readonly<Record<string, unknown>>,
  title: string,
  statusField?: string,
  leadField?: string,
) {
  const metaTitle = target.metadata.titleField;
  const dupTitle = metaTitle && readText(entity, metaTitle) === title.trim() ? [metaTitle] : [];
  return [
    detail.titleField ?? "title",
    ...dupTitle,
    ...(leadField ? [leadField] : []),
    ...(statusField ? [statusField] : []),
    ...(!detail.entityField ? [detail.outgoingField, detail.incomingField] : []),
  ];
}

export function readViewMeta(target: ResolvedObject, detail: Detail, loaded: LoadedObject, statusField?: string) {
  const title = objectTitle(loaded.entity, detail.titleField, target.metadata.label);
  const lead = readLead(target, loaded.entity, title);
  const skip = buildSkip(target, detail, loaded.entity, title, statusField, lead.leadField);
  const statusKey = readText(loaded.entity, statusField);
  const status = statusKey ? enumLabel(target.owner, target.metadata.locales, statusKey) : undefined;
  const outgoing = loaded.response[detail.outgoingField ?? "outgoing"];
  const incoming = loaded.response[detail.incomingField ?? "incoming"];
  return { skip, title, ...lead, status, statusKey, outgoing, incoming };
}
