import { messages } from "@madarch/contract-i18n";
import type { OperationDescriptor } from "@madarch/contract-operations";
import type { UiComponentContext, UiPageDefinition } from "@madarch/contract-ui";

type NavPages = NonNullable<UiComponentContext["pages"]>;

export function translateOperations(operations: readonly OperationDescriptor[]) {
  return operations.map((operation) => translateOperation(operation));
}

export function translateNavPages(pages: NavPages): NavPages {
  return pages.map((item) => ({ ...item, page: translatePage(item.pageId, item.page) }));
}

export function translatePage(pageId: string, page: UiPageDefinition): UiPageDefinition {
  if (!page.locales?.en?.title) return page;
  const translate = messages(`page-meta.${pageId}`, page.locales);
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
