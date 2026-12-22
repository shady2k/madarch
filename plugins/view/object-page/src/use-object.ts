import { t } from "./messages.ts";
import { useEffect, useState } from "react";
import { record, route, type UiComponentContext } from "@madarch/contract-ui";
import { parseEditSchema, type ParsedEditSchema } from "./schema-edit.ts";
import type { CollectionPresentation, Detail } from "./sections.tsx";

export interface ResolvedObject {
  readonly operation: string;
  readonly prefix: string;
  readonly id: string;
  readonly metadata: CollectionPresentation;
  readonly canUpdate: boolean;
}

export interface LoadedObject {
  readonly response: Record<string, unknown>;
  readonly entity: Record<string, unknown>;
}

const strProp = (props: UiComponentContext["props"], key: string, fallback?: string): string | undefined =>
  typeof props?.[key] === "string" ? props[key] : fallback;

export function resolveObject(context: UiComponentContext): ResolvedObject | undefined {
  const parts = context.route ?? route();
  const opName = strProp(context.props, "operation", parts[1]);
  const id = strProp(context.props, "id", parts[2]);
  if (!opName || !id) return undefined;
  const descriptor = context.operations.find((candidate) => candidate.name === opName);
  if (!descriptor?.collection) return undefined;
  const prefix = descriptor.name.replace(/\.list$/, "");
  const schemaOperation = descriptor.collection.schemaOperation ?? `${prefix}.schema`;
  const canUpdate =
    context.operations.some((op) => op.name === `${prefix}.update`) &&
    context.operations.some((op) => op.name === schemaOperation);
  return { operation: descriptor.name, prefix, id, metadata: descriptor.collection, canUpdate };
}

async function fetchObject(context: UiComponentContext, target: ResolvedObject, detail: Detail): Promise<LoadedObject> {
  const response = record(await context.invoke(detail.operation, { [detail.inputField]: target.id }, context.signal));
  if (!response) throw new Error(t("object-unavailable"));
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  if (!entity) throw new Error(t("object-unavailable"));
  return { response, entity };
}

const PREFETCH_KEY = "madarch.prefetched-object";

function readPrefetchedEntry(operation: string, id: string): Record<string, unknown> | null {
  try {
    const raw = sessionStorage.getItem(PREFETCH_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PREFETCH_KEY);
    const parsed = record(JSON.parse(raw));
    return parsed?.operation === operation && parsed.id === id ? (record(parsed.response) ?? null) : null;
  } catch {
    return null;
  }
}

function consumePrefetchedObject(target: ResolvedObject, detail: Detail): LoadedObject | null {
  const response = readPrefetchedEntry(detail.operation, target.id);
  if (!response) return null;
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  return entity ? { response, entity } : null;
}

export function useLoadedObject(context: UiComponentContext, target: ResolvedObject | undefined, reloadTick: number) {
  const detail = target?.metadata.detail;
  const [loaded, setLoaded] = useState<LoadedObject | null>(null);
  const [error, setError] = useState<string | null>(
    !target ? t("object-unavailable") : detail ? null : t("no-object-page"),
  );
  useEffect(() => {
    if (!target || !detail) return;
    if (reloadTick === 0) {
      const prefetched = consumePrefetchedObject(target, detail);
      if (prefetched) {
        setError(null);
        setLoaded(prefetched);
        return;
      }
    }
    let active = true;
    void fetchObject(context, target, detail)
      .then((res) => {
        if (active) {
          setError(null);
          setLoaded(res);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : t("object-unavailable"));
      });
    return () => {
      active = false;
    };
  }, [context, target, detail, reloadTick]);
  return { detail, loaded, error };
}

export function useObjectSchema(
  context: UiComponentContext,
  target: ResolvedObject | undefined,
): ParsedEditSchema | null {
  const [schema, setSchema] = useState<ParsedEditSchema | null>(null);
  useEffect(() => {
    if (!target) return;
    const operation = target.metadata.schemaOperation ?? `${target.prefix}.schema`;
    if (!context.operations.some((op) => op.name === operation)) return;
    let active = true;
    void context
      .invoke(operation, {}, context.signal)
      .then((res) => {
        if (active) setSchema(parseEditSchema(res, target.metadata.fields ?? {}));
      })
      .catch(() => {
        if (active) setSchema(null);
      });
    return () => {
      active = false;
    };
  }, [context, target]);
  return schema;
}
