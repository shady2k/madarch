import { messages } from "@madarch/contract-i18n";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { UiPageDefinition } from "@madarch/contract-ui";

export function translateOperations(operations: readonly OperationDescriptor[]) {
  return operations.map((operation) => translateOperation(operation));
}

export function translatePages(pages: readonly UiPageDefinition[]): readonly UiPageDefinition[] {
  return pages.map((page) => translatePage(page));
}

function translatePage(page: UiPageDefinition): UiPageDefinition {
  if (!page.locales?.en?.title) return page;
  const translate = messages(`page.${page.id}`, page.locales);
  return { ...page, title: translate("title") };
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
