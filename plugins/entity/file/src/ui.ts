import { fileSourceReadOperation } from "@madarch/contract-source";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import { locales, t } from "./messages.ts";
import { schema } from "./schema.ts";

export const fileUi: UiToken = { name: "entity.file.ui", version: "1.0.0" };
const sourceEntry = new URL("./source.tsx", import.meta.url).pathname;
const sourceLocales = { en: { label: locales.en["source-block"] }, ru: { label: locales.ru["source-block"] } };

export function createFileUi() {
  return uiPlugin(fileUi, [
    { slot: "component", version: "1.0.0", componentId: "entity.file.source", framework: "react", entry: sourceEntry },
    {
      slot: "object-extension",
      version: "1.0.0",
      extensionId: "entity.file:source",
      extension: {
        kind: "block",
        entityKind: schema.kind,
        label: t("source-block"),
        locales: sourceLocales,
        order: 10,
        requiresAll: [fileSourceReadOperation.name],
        node: { componentId: "entity.file.source", instanceId: "file-source" },
      },
    },
  ]);
}
