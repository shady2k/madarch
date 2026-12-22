import { messages, type Dictionaries } from "@madarch/contract-i18n";
import type { UiComponentContext } from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("ui.evidence-panel", { en, ru });
export type Bindings = NonNullable<NonNullable<UiComponentContext["props"]>["evidencePanel"]>;
export type LocaleOwner = { readonly owner: string; readonly locales: Dictionaries };

export function localeOwner(ctx: UiComponentContext, bindings?: Bindings): LocaleOwner | undefined {
  const op = bindings?.localeOperation;
  const hit = op ? ctx.operations.find((entry) => entry.name === op) : undefined;
  return hit?.owner && hit.collection?.locales ? { owner: hit.owner, locales: hit.collection.locales } : undefined;
}
function lookup(owner: LocaleOwner | undefined, key: string): string | undefined {
  const hit = owner ? messages(`entity.${owner.owner}`, owner.locales)(key) : key;
  return hit !== key ? hit : undefined;
}
export const ownerFieldLabel = (owner: LocaleOwner | undefined, field: string) =>
  lookup(owner, `field-${encodeURIComponent(field)}`);
export const ownerValueLabel = (owner: LocaleOwner | undefined, field: string, value: string) =>
  lookup(owner, `value-${encodeURIComponent(field)}:${encodeURIComponent(value)}`);
