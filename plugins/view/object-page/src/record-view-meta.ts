import { parseEdges } from "./relations-editor.tsx";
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

export function readViewMeta(target: ResolvedObject, detail: Detail, loaded: LoadedObject) {
  const skip = [
    detail.titleField ?? "title",
    "status",
    ...(!detail.entityField ? [detail.outgoingField, detail.incomingField] : []),
  ];
  const title = objectTitle(loaded.entity, detail.titleField, target.metadata.label);
  const statusKey = typeof loaded.entity.status === "string" ? loaded.entity.status : undefined;
  const status = statusKey ? enumLabel(target.prefix, target.metadata.locales, statusKey) : undefined;
  const outgoing = loaded.response[detail.outgoingField ?? "outgoing"];
  const incoming = loaded.response[detail.incomingField ?? "incoming"];
  const linkCount = new Set([...parseEdges(incoming), ...parseEdges(outgoing)].map(({ id }) => id)).size;
  return { skip, title, status, statusKey, outgoing, incoming, linkCount };
}
