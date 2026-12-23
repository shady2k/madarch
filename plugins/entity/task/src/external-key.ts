import type { Query } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
import { loadSnapshot, type EntityRuntime, type EntityBase } from "./store.ts";

interface ExternalRef {
  readonly tracker?: string;
  readonly externalKey?: string;
}
type ExternalKeyed = EntityBase & ExternalRef;

export function resolveExternalKey(trackerRaw?: string, keyRaw?: string): ExternalRef {
  const [tracker, externalKey] = [trackerRaw?.trim(), keyRaw?.trim()];
  if ((tracker === undefined) !== (externalKey === undefined))
    throw new Error("tracker and externalKey must be provided together");
  return tracker !== undefined && externalKey !== undefined ? { tracker, externalKey } : {};
}
const keyOf = (t: string, k: string) => JSON.stringify([t.trim().toLowerCase(), k.trim()]);
const extQuery = (e: ExternalKeyed): Query => ({
  nodeType: "task",
  nodeFields: [
    { field: "tracker", value: e.tracker ?? "", ignoreCase: true },
    { field: "externalKey", value: e.externalKey ?? "" },
  ],
});
export async function checkExternalKey(
  rt: EntityRuntime,
  ctx: OperationContext,
  entity: ExternalKeyed,
  exceptId?: string,
) {
  if (entity.tracker === undefined || entity.externalKey === undefined) return;
  const { snapshot } = await loadSnapshot<ExternalKeyed>(rt, ctx, "task", extQuery(entity));
  const target = keyOf(entity.tracker, entity.externalKey);
  const dup = [...snapshot.entities.values()].some(
    (o) =>
      o.id !== exceptId &&
      o.tracker !== undefined &&
      o.externalKey !== undefined &&
      keyOf(o.tracker, o.externalKey) === target,
  );
  if (dup) throw new Error(`Task external key already exists: ${entity.tracker}/${entity.externalKey}`);
}
