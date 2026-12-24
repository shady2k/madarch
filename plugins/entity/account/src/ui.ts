import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { locales, t } from "./messages.ts";
import { schema } from "./schema.ts";

export const accountUi: UiToken = { name: "entity.account.ui", version: "1.0.0" };
const linkPersonEntry = new URL("./link-person.tsx", import.meta.url).pathname;
const linkPersonLocales = { en: { label: locales.en["link-block"] }, ru: { label: locales.ru["link-block"] } };

export function createAccountUi() {
  return uiPlugin(accountUi, [
    {
      slot: "component",
      version: "1.0.0",
      componentId: "entity.account.link-person",
      framework: "react",
      entry: linkPersonEntry,
    },
    {
      slot: "object-extension",
      version: "1.0.0",
      extensionId: "entity.account:link-person",
      extension: {
        kind: "block",
        entityKind: schema.kind,
        label: t("link-block"),
        locales: linkPersonLocales,
        order: 10,
        requiresAll: ["person.list", "account.relation.link", "account.relation.unlink"],
        node: { componentId: "entity.account.link-person", instanceId: "account-link-person" },
      },
    },
  ]);
}
