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

function parseTypes(value: unknown): readonly SourceTypeOption[] {
  const items = jsonObject(value as Json)?.items;
  return Array.isArray(items)
    ? items
        .map(jsonObject)
        .filter((item): item is JsonObject => item !== undefined)
        .flatMap((item) => parseType(item) ?? [])
    : [];
}

export function useSourceTypes(context: UiComponentContext): SourceTypesState {
  const [state, setState] = useState<SourceTypesState>({ failed: false });
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    void context.invoke("connections.types", {}, signal).then(
      (reply) => {
        if (!signal.aborted) setState({ types: parseTypes(reply), failed: false });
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
