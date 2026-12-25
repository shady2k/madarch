import { messages, missingLabel } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const tr = messages("page.automations", { en, ru });
export const [t, pageLocales] = [tr, { en: { title: en.title }, ru: { title: ru.title } }];
export const tKey = (key: string | undefined, diagnosticKey: string) =>
  key && Object.hasOwn(en, key) ? tr(key) : missingLabel("page.automations", key ?? diagnosticKey);

const viaLabels: Readonly<Record<string, () => string>> = {
  web: () => t("via-web"),
  cli: () => t("via-cli"),
  mcp: () => t("via-mcp"),
  webhook: () => t("via-webhook"),
  system: () => t("via-system"),
  "automation:manual": () => t("via-automation:manual"),
  "automation:event": () => t("via-automation:event"),
  "automation:schedule": () => t("via-automation:schedule"),
};
export const viaLabel = (value: string): string => {
  const label = viaLabels[value];
  return label ? label() : missingLabel("page.automations", `via-${value}`);
};

export const actorKindLabel = (value: string): string => {
  const key = `actor-kind-${value}`;
  return Object.hasOwn(en, key) ? t(key as keyof typeof en) : missingLabel("page.automations", key);
};
