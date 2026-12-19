import type { EntityBase, EntitySnapshot } from "./store.ts";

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

export function assertUniqueExternalKey<T extends ExternalKeyed>(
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
