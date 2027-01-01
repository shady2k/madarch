import { connectionsTypesOperation } from "@madarch/contract-fill";
import { useEffect, useState } from "react";
import { localization } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { showToast, type UiComponentContext, jsonObject, type JsonObject, type JsonValue } from "@madarch/contract-ui";

type Json = JsonValue | undefined;

export interface SourceTypeOption {
  readonly id: string;
  readonly displayNames: Json;
  readonly locationLabels: Json;
  readonly supportsRemote?: boolean;
}

export interface SourceTypesState {
  readonly types?: readonly SourceTypeOption[];
  readonly failed: boolean;
}

const text = (value: Json) => (typeof value === "string" ? value : "");

export function localized(value: Json): string {
  const labels = jsonObject(value);
  const lang = localization()?.language().split("-")[0] ?? "en";
  return text(labels?.[lang] ?? labels?.en);
}

function parseType(raw: JsonObject): SourceTypeOption | undefined {
  const id = text(raw.id);
  if (!id) return undefined;
  return {
    id,
    displayNames: jsonObject(raw.displayNames),
    locationLabels: jsonObject(raw.locationLabels),
    ...(typeof raw.supportsRemote === "boolean" ? { supportsRemote: raw.supportsRemote } : {}),
  };
}

export function useSourceTypes(context: UiComponentContext): SourceTypesState {
  const [state, setState] = useState<SourceTypesState>({ failed: false });
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void connectionsTypesOperation.call({ invoke: (name, input) => context.invoke(name, input, signal) }, {}).then(
      ({ items }) => {
        if (!signal.aborted) setState({ types: items.flatMap((item) => parseType(item) ?? []), failed: false });
      },
      () => {
        if (!signal.aborted) {
          setState({ types: [], failed: true });
          showToast({ variant: "alert", message: t("load-error") });
        }
      },
    );
    return () => {
      controller.abort();
    };
  }, [context]);
  return state;
}
