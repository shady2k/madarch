import { entityId } from "@madarch/entity-runtime";

export const relationId = (type: string, from: string, to: string) =>
  type === "partOf" || type === "supersedes" || type === "doc.adr-system"
    ? entityId("rel", [type, from, to])
    : `${type}:${from}:${to}`;
