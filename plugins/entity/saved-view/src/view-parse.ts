import { parseViewSpec, type ObjectRef, type ViewSpec } from "@madarch/contract-object";
import type { OperationContext } from "@madarch/contract-operations";
import { readRowSetText, readStoredView, verifyEntityRead, type Node } from "@madarch/entity-runtime";
import { z } from "zod";
import { schema } from "./schema.ts";

export const normalizeSource = ({ entityKind, id }: ObjectRef): ObjectRef => ({
  entityKind: entityKind.trim(),
  id: id.trim(),
});

const nonBlankText = z.string().refine((value) => value.trim().length > 0);
const sourceRef = z.object({ entityKind: nonBlankText, id: nonBlankText });
export const listRequest = z.object({ source: sourceRef });
export const saveRequest = listRequest.extend({
  title: nonBlankText,
  settings: z.custom<ViewSpec>((value) => parseViewSpec(value) !== undefined),
  id: z.string().optional(),
  key: z.string().optional(),
  requestId: z.string().optional(),
  expectedVersion: z.number().int().positive().optional(),
  isDefault: z.boolean().optional(),
});

export function normalizeSaveInput(raw: z.output<typeof saveRequest>) {
  return {
    ...raw,
    source: normalizeSource(raw.source),
    title: raw.title.trim(),
    id: readRowSetText(raw.id),
    key: readRowSetText(raw.key),
    requestId: readRowSetText(raw.requestId) ?? `sv-${crypto.randomUUID()}`,
    isDefault: raw.isDefault ?? false,
  };
}
export function verifySourceRead(source: ObjectRef, context: OperationContext, signal: AbortSignal): Promise<void> {
  return verifyEntityRead(
    source,
    context.describeWorkspaceReads?.() ?? [],
    context.scopedInvoke ?? context.invoke,
    signal,
    { unavailable: "Source unavailable", notFound: "Source not found" },
  );
}

export function decodeView(node: Node) {
  return {
    ref: { entityKind: schema.kind, id: node.id },
    title: typeof node["title"] === "string" ? node["title"] : node.id,
    version: typeof node["version"] === "number" ? node["version"] : 1,
    isDefault: node["isDefault"] === true,
    settings: readStoredView(node["settingsJson"]) ?? {},
  };
}
