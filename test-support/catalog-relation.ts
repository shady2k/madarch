import type { CatalogRelation } from "../plugins/page/catalog/src/presentation.ts";

export function catalogRelation(
  self: string,
  id: string,
  direction: CatalogRelation["direction"],
  peer: string,
  label: string,
  targetLabel = peer,
  flags: Partial<Pick<CatalogRelation, "required" | "managed" | "keyOnly">> = {},
): CatalogRelation {
  return {
    id,
    from: direction === "forward" ? self : peer,
    to: direction === "forward" ? peer : self,
    direction,
    label,
    target: { prefix: peer, label: targetLabel },
    required: false,
    managed: false,
    keyOnly: false,
    ...flags,
  };
}
