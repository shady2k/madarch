import type { OperationDescriptor } from "@madarch/contract-operations";
const OPERATION_PREFIX = /^([a-z][a-z0-9-]*)\./;
const trimmed = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};
export function registeredEntityKind(
  descriptor: Pick<OperationDescriptor, "name" | "entityKind" | "entityType">,
): string | undefined {
  const kind = trimmed(descriptor.entityKind);
  const prefix = OPERATION_PREFIX.exec(descriptor.name)?.[1];
  if (!kind || !prefix) return undefined;
  const local = kind.slice(kind.lastIndexOf(".") + 1);
  const type = trimmed(descriptor.entityType);
  return [kind, local, type].includes(prefix) ? kind : undefined;
}
