import { useEffect, useState } from "react";
import { localization } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { record, showToast, type UiComponentContext } from "@madarch/contract-ui";

export interface SourceTypeOption {
  readonly id: string;
  readonly displayNames: unknown;
  readonly locationLabels: unknown;
  readonly supportsRemote?: boolean;
}

export interface SourceTypesState {
  readonly types?: readonly SourceTypeOption[];
  readonly failed: boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function localized(value: unknown): string {
  const labels = record(value);
  const lang = localization()?.language().split("-")[0] ?? "en";
  return text(labels?.[lang] ?? labels?.en);
}

function parseType(raw: Record<string, unknown>): SourceTypeOption | undefined {
  const id = text(raw.id);
  if (!id) return undefined;
  return {
    id,
    displayNames: record(raw.displayNames),
    locationLabels: record(raw.locationLabels),
    ...(typeof raw.supportsRemote === "boolean" ? { supportsRemote: raw.supportsRemote } : {}),
  };
}

function parseTypes(value: unknown): readonly SourceTypeOption[] {
  const items = record(value)?.items;
  return Array.isArray(items)
    ? items
        .map(record)
        .filter((item): item is Record<string, unknown> => item !== undefined)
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
