import { entityId } from "@madarch/entity-runtime";

export const relationId = (type: string, from: string, to: string) =>
  type === "partOf" || type === "supersedes" ? entityId("rel", [type, from, to]) : `${type}:${from}:${to}`;
