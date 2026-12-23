import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("view.tracker", { en, ru });

export const pageLocales = {
  en: { title: en.title },
  ru: { title: ru.title },
} as const;

export const workTabLocales = {
  en: { label: en["work-tab"] },
  ru: { label: ru["work-tab"] },
} as const;

export const moveStageLocales = {
  en: { label: en["move-stage-action"] },
  ru: { label: ru["move-stage-action"] },
} as const;

export const myTasksLocales = {
  en: { label: en["my-tasks-block"] },
  ru: { label: ru["my-tasks-block"] },
} as const;
