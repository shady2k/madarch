import { metadataTitle } from "@madarch/contract-i18n";
import type { UiComponentContext } from "@madarch/contract-ui";

export function operationTitle(ctx: UiComponentContext | undefined, operation: string): string | undefined {
  if (!operation) return undefined;
  const op = ctx?.operations.find((item) => item.name === operation);
  return metadataTitle(op?.owner ?? "page.automations", operation, op?.locales);
}
