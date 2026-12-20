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
  const canUpdate =
    context.operations.some((op) => op.name === `${prefix}.update`) &&
    context.operations.some((op) => op.name === `${prefix}.schema`);
  return { operation: descriptor.name, prefix, id, metadata: descriptor.collection, canUpdate };
}

async function fetchObject(context: UiComponentContext, target: ResolvedObject, detail: Detail): Promise<LoadedObject> {
  const response = record(await context.invoke(detail.operation, { [detail.inputField]: target.id }, context.signal));
  if (!response) throw new Error("This object is unavailable.");
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  if (!entity) throw new Error("This object is unavailable.");
  return { response, entity };
}

export function useLoadedObject(context: UiComponentContext, target: ResolvedObject | undefined, reloadTick: number) {
  const detail = target?.metadata.detail;
  const [loaded, setLoaded] = useState<LoadedObject | null>(null);
  const [error, setError] = useState<string | null>(
    !target ? "This object is unavailable." : detail ? null : "This collection has no object page.",
  );
  useEffect(() => {
    if (!target || !detail) return;
    let active = true;
    void fetchObject(context, target, detail)
      .then((res) => {
        if (active) {
          setError(null);
          setLoaded(res);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "This object is unavailable.");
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
    if (!target || !context.operations.some((op) => op.name === `${target.prefix}.schema`)) return;
    let active = true;
    void context
      .invoke(`${target.prefix}.schema`, {}, context.signal)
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
