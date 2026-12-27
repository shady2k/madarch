import { localization } from "@madarch/contract-i18n";
import { useEffect, useState, useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};
const defaultLanguage = () => "en";

export function useReadingLanguage(): string {
  const runtime = localization();
  return useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
}
import { targetKey, type LayoutAvailable, type ObjectRef, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { loadObjectModel, type LoadedObjectModel } from "./model.ts";

const BUILTIN_FORMATS = ["plain", "markdown", "mermaid", "sequence", "label-list", "step-list"] as const;

function extensionAllowed(
  item: NonNullable<UiComponentContext["objectExtensions"]>[number],
  entityKind: string,
  opNames: ReadonlySet<string>,
  hasComp: UiComponentContext["hasReactComponent"],
): boolean {
  if (item.extension.entityKind !== entityKind) return false;
  if (!item.extension.requiresAll.every((req) => opNames.has(req))) return false;
  return !hasComp || hasComp(item.extension.node.componentId);
}

export function computeAvailable(context: UiComponentContext, entityKind: string): LayoutAvailable {
  const formats = new Set<string>(BUILTIN_FORMATS);
  for (const f of context.rendererFormats ?? []) formats.add(f);
  const opNames = new Set(context.operations.map((o) => o.name));
  const extensions = new Set<string>();
  for (const item of context.objectExtensions ?? []) {
    if (extensionAllowed(item, entityKind, opNames, context.hasReactComponent)) extensions.add(item.extensionId);
  }
  return { formats, extensions };
}

function runLoad(
  context: UiComponentContext,
  ref: ObjectRef,
  readingLang: string,
  reqKey: string,
  setLoaded: (v: { readonly key: string; readonly value: LoadedObjectModel } | null) => void,
  setError: (v: { readonly key: string; readonly message: string } | null) => void,
) {
  const ctrl = new AbortController();
  const signal = AbortSignal.any([context.signal, ctrl.signal]);
  void loadObjectModel(context, ref, signal, readingLang).then(
    (value) => {
      if (!signal.aborted) {
        setError(null);
        setLoaded({ key: reqKey, value });
      }
    },
    () => {
      if (!signal.aborted) {
        setLoaded(null);
        setError({ key: reqKey, message: t("object-unavailable") });
      }
    },
  );
  return () => {
    ctrl.abort();
  };
}

function visibleResult<T>(
  pending: boolean,
  entry: { readonly key: string; readonly value: T } | null,
  reqKey: string,
): T | null {
  return !pending && entry?.key === reqKey ? entry.value : null;
}

export function useObjectLoader(
  context: UiComponentContext,
  ref: ObjectRef | undefined,
  reloadTick: number,
  readingLang: string,
) {
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly value: LoadedObjectModel } | null>(null);
  const [error, setError] = useState<{ readonly key: string; readonly value: string } | null>(null);
  const reqKey = ref ? `${ref.entityKind}:${ref.id}:${readingLang}:${String(reloadTick)}` : "";
  const pending = context.discoveryCurrent === false;
  useEffect(() => {
    if (!ref || pending) {
      setLoaded(null);
      setError(null);
      return;
    }
    return runLoad(context, ref, readingLang, reqKey, setLoaded, (v) => {
      setError(v ? { key: v.key, value: v.message } : null);
    });
  }, [context.operations, context.invoke, context.signal, pending, ref?.entityKind, ref?.id, readingLang, reqKey]);
  return { loaded: visibleResult(pending, loaded, reqKey), error: visibleResult(pending, error, reqKey) };
}

export function useTitleSync(
  context: UiComponentContext,
  ref: ObjectRef | undefined,
  title: string | undefined,
  error: string | null,
) {
  const tabKey = context.activeTab?.key ?? (ref ? targetKey({ kind: "object", ref }) : undefined);
  const unavailableLabel = error ? t("unavailable") : undefined;
  useEffect(() => {
    if (!tabKey) return;
    if (error) {
      context.clearPageTitle?.(tabKey);
      if (unavailableLabel) context.setPageTitle?.(tabKey, unavailableLabel);
    } else if (title) context.setPageTitle?.(tabKey, title);
  }, [context.setPageTitle, context.clearPageTitle, tabKey, title, error, unavailableLabel]);
}
