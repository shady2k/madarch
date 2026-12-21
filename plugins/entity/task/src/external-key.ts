import type { Query } from "@madarch/contract-graph";
import type { OperationContext } from "@madarch/contract-operations";
import { loadSnapshot, type EntityRuntime, type EntityBase, type EntitySnapshot } from "./store.ts";
interface ExternalKeyed extends EntityBase {
  readonly tracker?: string;
  readonly externalKey?: string;
}
interface ExternalRef {
  readonly tracker?: string;
  readonly externalKey?: string;
}
export function resolveExternalKey(trackerRaw?: string, keyRaw?: string): ExternalRef {
  const tracker = trackerRaw?.trim();
  const externalKey = keyRaw?.trim();
  if ((tracker === undefined) !== (externalKey === undefined)) {
    throw new Error("tracker and externalKey must be provided together");
  }
  return tracker !== undefined && externalKey !== undefined ? { tracker, externalKey } : {};
}
function externalRefKey(tracker: string, externalKey: string): string {
  return JSON.stringify([tracker.trim().toLowerCase(), externalKey.trim()]);
}
function sameExternalKey(other: ExternalKeyed, target: string, excludeId?: string): boolean {
  if (other.id === excludeId || other.tracker === undefined || other.externalKey === undefined) return false;
  return externalRefKey(other.tracker, other.externalKey) === target;
}
function assertUniqueExternalKey<T extends ExternalKeyed>(
  snapshot: EntitySnapshot<T>,
  entity: T,
  excludeId?: string,
): void {
  if (entity.tracker === undefined || entity.externalKey === undefined) return;
  const target = externalRefKey(entity.tracker, entity.externalKey);
  if ([...snapshot.entities.values()].some((other) => sameExternalKey(other, target, excludeId))) {
    throw new Error(`Task external key already exists: ${entity.tracker}/${entity.externalKey}`);
  }
}

const extKeyQuery = (entity: ExternalKeyed): Query => ({
  nodeType: "task",
  nodeFields: [
    { field: "tracker", value: entity.tracker ?? "", ignoreCase: true },
    { field: "externalKey", value: entity.externalKey ?? "" },
  ],
});
export async function checkExternalKey(
  rt: EntityRuntime,
  ctx: OperationContext,
  entity: ExternalKeyed,
  exceptId?: string,
) {
  if (entity.tracker === undefined || entity.externalKey === undefined) return;
  const { snapshot } = await loadSnapshot<ExternalKeyed>(rt, ctx, "task", extKeyQuery(entity));
  assertUniqueExternalKey(snapshot, entity, exceptId);
}
