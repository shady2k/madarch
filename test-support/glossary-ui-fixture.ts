import type { Localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { schema as glossarySchema } from "../plugins/entity/glossary-term/src/schema.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import GlossaryView from "../plugins/view/glossary/src/browser.tsx";

export const GLOSSARY_BINDINGS = PRODUCT_MANAGEMENT_PRESET.views.glossary;
const col = {
  space: "Entities",
  label: "Glossary",
  columns: ["name"],
  schemaOperation: "glossary-term.schema",
  titleField: glossarySchema.titleField,
  summaryField: glossarySchema.summaryField,
  locales: glossarySchema.locales,
};
export const GLOSSARY_OPS: readonly OperationDescriptor[] = [
  { name: "glossary-term.list", owner: "glossary-term", description: "glossary-term.list", collection: col },
  ...["schema", "get", "create"].map((n) => ({
    name: `glossary-term.${n}`,
    owner: "glossary-term",
    description: `glossary-term.${n}`,
  })),
];
export const GLOSSARY_SCHEMA_REPLY = {
  ...glossarySchema,
  fieldRules: glossarySchema.fields,
  fields: Object.keys(glossarySchema.fields),
  relations: { out: ["defines"] },
};
export const GLOSSARY_WIDGETS = Object.entries({
  "ui.alert": AlertPlugin,
  "ui.badge": BadgePlugin,
  "ui.button": ButtonPlugin,
  "ui.card": CardPlugin,
  "ui.choice-menu": ChoiceMenuPlugin,
  "ui.definition-list": DefinitionListPlugin,
  "ui.field-label": FormPlugin,
  "ui.form": FormPlugin,
  "ui.icon": IconPlugin,
  "ui.input": InputPlugin,
  "ui.page-header": PageHeaderPlugin,
  "ui.sheet": SheetPlugin,
  "ui.skeleton": SkeletonPlugin,
  "ui.textarea": TextareaPlugin,
  "view.glossary": GlossaryView,
});
export const makeGlossaryI18n = (lang: "ru" | "en"): Localization => ({
  language: () => lang,
  languages: () => ["ru", "en"],
  select: () => undefined,
  subscribe: () => () => undefined,
  translate: (_ns, dicts, key, vals) =>
    (dicts[lang]?.[key] ?? dicts.en?.[key] ?? key).replace(/{{\s*([\w-]+)\s*}}/g, (m, k: string) =>
      vals && Object.hasOwn(vals, k) ? String(vals[k]) : m,
    ),
});
