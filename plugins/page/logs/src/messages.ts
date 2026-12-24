import type { Actor, Via } from "@madarch/contract-audit";
import { messages, missingLabel } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("page.logs", { en, ru });
export const pageLocales = (key: "title" | "events-title") => ({ en: { title: en[key] }, ru: { title: ru[key] } });

const viaLabels = {
  web: () => t("via-web"),
  cli: () => t("via-cli"),
  mcp: () => t("via-mcp"),
  webhook: () => t("via-webhook"),
  system: () => t("via-system"),
  "automation:manual": () => t("via-automation:manual"),
  "automation:event": () => t("via-automation:event"),
  "automation:schedule": () => t("via-automation:schedule"),
} satisfies Record<Via, () => string>;
export const viaLabel = (value: string): string =>
  Object.hasOwn(viaLabels, value)
    ? viaLabels[value as keyof typeof viaLabels]()
    : missingLabel("page.logs", `via-${value}`);

const actorKindLabels: Readonly<Partial<Record<string, () => string>>> = {
  user: () => t("actor-kind-user"),
  agent: () => t("actor-kind-agent"),
  automation: () => t("actor-kind-automation"),
  system: () => t("actor-kind-system"),
} satisfies Record<Actor["kind"], () => string>;
export const actorKindLabel = (value: string): string =>
  Object.hasOwn(actorKindLabels, value)
    ? (actorKindLabels[value]?.() ?? missingLabel("page.logs", `actor-kind-${value}`))
    : missingLabel("page.logs", `actor-kind-${value}`);

const outcomeLabels = {
  committed: () => t("outcome-committed"),
  failed: () => t("outcome-failed"),
  denied: () => t("outcome-denied"),
  rolled_back: () => t("outcome-rolled_back"),
  unknown: () => t("outcome-unknown"),
  success: () => t("outcome-success"),
  succeeded: () => t("outcome-succeeded"),
  completed: () => t("outcome-completed"),
  error: () => t("outcome-error"),
  running: () => t("outcome-running"),
  partial: () => t("outcome-partial"),
  cancelled: () => t("outcome-cancelled"),
  skipped: () => t("outcome-skipped"),
  revoked: () => t("outcome-revoked"),
  queued: () => t("outcome-queued"),
} satisfies Record<string, () => string>;
export const outcomeLabel = (value: string): string =>
  Object.hasOwn(outcomeLabels, value)
    ? outcomeLabels[value as keyof typeof outcomeLabels]()
    : missingLabel("page.logs", `outcome-${value}`);
