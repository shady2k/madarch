import { messages } from "@madarch/contract-i18n";
import type { OperationDescriptor } from "@madarch/contract-operations";

export function translateOperations(operations: readonly OperationDescriptor[]) {
  return operations.map((operation) => translateOperation(operation));
}

function translateOperation(operation: OperationDescriptor): OperationDescriptor {
  const collection = operation.collection;
  if (!collection?.locales) return operation;
  const translate = messages(`entity.${operation.owner}`, collection.locales);
  const en = collection.locales.en;
  const key = en?.label ? "label" : "menu";
  return {
    ...operation,
    collection: { ...collection, label: en?.[key] ? translate(key) : collection.label, space: translate("space") },
  };
}
