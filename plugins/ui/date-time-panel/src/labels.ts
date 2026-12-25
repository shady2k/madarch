import type { UiDateTimeLabels } from "@madarch/contract-ui";
import { t } from "./messages.ts";

function defaultLabels(): UiDateTimeLabels {
  return {
    none: t("none"),
    title: t("title"),
    clear: t("clear"),
    done: t("done"),
    hour: t("hour"),
    minute: t("minute"),
    second: t("second"),
    previous: t("previous"),
    next: t("next"),
    close: t("close"),
    invalid: t("invalid"),
  };
}

export function resolveLabels(labels?: Partial<UiDateTimeLabels>): UiDateTimeLabels {
  return { ...defaultLabels(), ...labels };
}
