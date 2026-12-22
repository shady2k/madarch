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
interface ScopedState<T> {
  readonly key: string;
  readonly operations: UiComponentContext["operations"];
  readonly invoke: UiComponentContext["invoke"];
  readonly value: T;
}
interface FetchSpec {
  readonly detail: Detail | undefined;
  readonly unavailable: string | null;
  readonly key: string;
  readonly id?: string;
}
const strProp = (props: UiComponentContext["props"], key: string, fallback?: string): string | undefined =>
  typeof props?.[key] === "string" ? props[key] : fallback;
const hasOp = (operations: UiComponentContext["operations"], name: string): boolean =>
  operations.some((op) => op.name === name);
const matchesScope = <T>(
  state: ScopedState<T> | null,
  key: string,
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
): state is ScopedState<T> =>
  state !== null && state.key === key && state.operations === operations && state.invoke === invoke;
export function resolveObject(context: UiComponentContext): ResolvedObject | undefined {
  const parts = context.route ?? route();
  const [opName, id] = [strProp(context.props, "operation", parts[1]), strProp(context.props, "id", parts[2])];
  if (!opName || !id) return undefined;
  const descriptor = context.operations.find((candidate) => candidate.name === opName);
  if (!descriptor?.collection) return undefined;
  const prefix = descriptor.name.replace(/\.list$/, "");
  const schemaOp = descriptor.collection.schemaOperation ?? `${prefix}.schema`;
  const canUpdate = hasOp(context.operations, `${prefix}.update`) && hasOp(context.operations, schemaOp);
  return { operation: descriptor.name, prefix, id, metadata: descriptor.collection, canUpdate };
}
function linkAbort(parent: AbortSignal) {
  const controller = new AbortController();
  const onAbort = () => {
    controller.abort(parent.reason);
  };
  if (parent.aborted) controller.abort(parent.reason);
  else parent.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    cleanup: () => {
      parent.removeEventListener("abort", onAbort);
      controller.abort();
    },
  };
}
async function fetchObject(
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
  signal: AbortSignal,
  id: string,
  detail: Detail,
): Promise<LoadedObject> {
  if (!hasOp(operations, detail.operation)) throw new Error(t("object-unavailable"));
  const response = record(await invoke(detail.operation, { [detail.inputField]: id }, signal));
  if (!response) throw new Error(t("object-unavailable"));
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  if (!entity) throw new Error(t("object-unavailable"));
  return { response, entity };
}
function readRequestSpec(operations: UiComponentContext["operations"], target: ResolvedObject | undefined): FetchSpec {
  const detail = target?.metadata.detail;
  if (!target) return { detail, unavailable: t("object-unavailable"), key: "" };
  if (!detail) return { detail, unavailable: t("no-object-page"), key: "" };
  const unavailable = hasOp(operations, detail.operation) ? null : t("object-unavailable");
  return { detail, unavailable, key: `${target.operation}:${target.id}:${detail.operation}`, id: target.id };
}
function visibleLoadedState(
  pending: boolean,
  spec: FetchSpec,
  loaded: ScopedState<LoadedObject> | null,
  error: ScopedState<string> | null,
  operations: UiComponentContext["operations"],
  invoke: UiComponentContext["invoke"],
) {
  if (pending) return { detail: spec.detail, loaded: null, error: null };
  const current = !spec.unavailable && matchesScope(loaded, spec.key, operations, invoke) ? loaded.value : null;
  const currentError = matchesScope(error, spec.key, operations, invoke) ? error.value : null;
  return { detail: spec.detail, loaded: current, error: spec.unavailable ?? currentError };
}
function runObjectFetch(
  scope: { key: string; operations: UiComponentContext["operations"]; invoke: UiComponentContext["invoke"] },
  signal: AbortSignal,
  id: string,
  detail: Detail,
  setLoaded: (s: ScopedState<LoadedObject> | null) => void,
  setError: (s: ScopedState<string> | null) => void,
) {
  const linked = linkAbort(signal);
  void fetchObject(scope.operations, scope.invoke, linked.controller.signal, id, detail)
    .then((value) => {
      if (linked.controller.signal.aborted) return;
      setError(null);
      setLoaded({ ...scope, value });
    })
    .catch((err: unknown) => {
      if (linked.controller.signal.aborted) return;
      setLoaded(null);
      setError({ ...scope, value: err instanceof Error ? err.message : t("object-unavailable") });
    });
  return linked.cleanup;
}
export function useLoadedObject(context: UiComponentContext, target: ResolvedObject | undefined, reloadTick: number) {
  const { operations, invoke, signal, discoveryCurrent } = context;
  const pending = discoveryCurrent === false;
  const spec = readRequestSpec(operations, target);
  const { key, id, unavailable, detail } = spec;
  const [op, inputField, idField, entityField] = [
    detail?.operation,
    detail?.inputField,
    detail?.idField,
    detail?.entityField,
  ];
  const [loaded, setLoaded] = useState<ScopedState<LoadedObject> | null>(null);
  const [error, setError] = useState<ScopedState<string> | null>(null);
  useEffect(() => {
    if (pending || unavailable || !id || !op || !inputField) {
      setLoaded(null);
      setError(null);
      return;
    }
    const req: Detail = {
      operation: op,
      inputField,
      idField: idField ?? "id",
      ...(entityField ? { entityField } : {}),
    };
    return runObjectFetch({ key, operations, invoke }, signal, id, req, setLoaded, setError);
  }, [pending, operations, invoke, signal, id, op, inputField, idField, entityField, key, unavailable, reloadTick]);
  return visibleLoadedState(pending, spec, loaded, error, operations, invoke);
}
function readSchemaTarget(context: UiComponentContext, target: ResolvedObject | undefined) {
  const operation = target ? (target.metadata.schemaOperation ?? `${target.prefix}.schema`) : undefined;
  const allowed = operation !== undefined && hasOp(context.operations, operation);
  return { operation, active: context.discoveryCurrent !== false && allowed, fields: target?.metadata.fields };
}
export function useObjectSchema(
  context: UiComponentContext,
  target: ResolvedObject | undefined,
): ParsedEditSchema | null {
  const { operations, invoke, signal } = context;
  const { operation, active, fields } = readSchemaTarget(context, target);
  const [schema, setSchema] = useState<ScopedState<ParsedEditSchema | null> | null>(null);
  useEffect(() => {
    if (!active || !operation) {
      setSchema(null);
      return;
    }
    const linked = linkAbort(signal);
    void invoke(operation, {}, linked.controller.signal)
      .then((res) => {
        if (!linked.controller.signal.aborted)
          setSchema({ key: operation, operations, invoke, value: parseEditSchema(res, fields ?? {}) });
      })
      .catch(() => {
        if (!linked.controller.signal.aborted) setSchema(null);
      });
    return linked.cleanup;
  }, [operations, invoke, signal, operation, active, fields]);
  return active && operation && matchesScope(schema, operation, operations, invoke) ? schema.value : null;
}
