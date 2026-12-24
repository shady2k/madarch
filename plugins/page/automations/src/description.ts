import { localization } from "@madarch/contract-i18n";
import type { UiComponentContext } from "@madarch/contract-ui";

type OpLocales = NonNullable<UiComponentContext["operations"][number]["locales"]>;
function operationLocales(ctx: UiComponentContext | undefined, operation: string): OpLocales | undefined {
  if (!ctx || !operation) return undefined;
  const op = ctx.operations.find((item) => item.name === operation);
  return op?.locales;
}
export function operationTitle(ctx: UiComponentContext | undefined, operation: string): string | undefined {
  const locales = operationLocales(ctx, operation);
  if (!locales) return undefined;
  const lang = localization()?.language().split("-")[0] ?? "en";
  return locales[lang]?.title ?? locales.en?.title;
}
