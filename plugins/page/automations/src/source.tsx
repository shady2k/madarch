import { useEffect, useMemo, useRef, useState } from "react";
import {
  hashHref,
  type OperationDispatch,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiPageLoadingProps,
  jsonObject,
  type JsonValue,
} from "@madarch/contract-ui";
import { fieldMenu, fieldValue, setField } from "./dispatch.tsx";
import { t } from "./messages.ts";
import { fText, type Row } from "./rows.tsx";

type Json = JsonValue | undefined;

type FormState = { input: Row; change: (input: Row) => void };
type ControlProps = {
  ctx: UiComponentContext;
  rows: Row[] | null | undefined;
  selection: NonNullable<OperationDispatch["sourceSelection"]>;
  selected: Row | undefined;
  allSources?: boolean;
  change: (id: string) => void;
  disabled: boolean;
};
function useSourceOptions(ctx: UiComponentContext, operation?: string) {
  const { invoke, signal } = ctx;
  const scope = useMemo(() => ({ invoke, signal, operation }), [invoke, signal, operation]);
  const [result, set] = useState<{ scope: typeof scope; rows: Row[] | null }>();
  useEffect(() => {
    if (!scope.operation) return;
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, scope.signal]);
    void scope.invoke(scope.operation, {}, signal).then(
      (reply) => {
        const items = jsonObject(reply as Json)?.items;
        if (!signal.aborted)
          set({
            scope,
            rows: Array.isArray(items)
              ? (items as JsonValue[]).map(jsonObject).filter((item) => item !== undefined)
              : null,
          });
      },
      () => {
        if (!signal.aborted) set({ scope, rows: null });
      },
    );
    return () => {
      ac.abort();
    };
  }, [scope]);
  return result?.scope === scope ? result.rows : undefined;
}
export function SourceControl({ ctx, rows, selection, selected, allSources, change, disabled }: ControlProps) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const Actions = ctx.component<UiFormActionsProps>("ui.form-actions");
  const Alert = ctx.component<UiAlertProps>("ui.alert");
  if (rows === undefined) {
    const PageLoading = ctx.component<UiPageLoadingProps>("ui.page-loading");
    return <PageLoading label={t("loading")} variant="strip" />;
  }
  if (rows === null) return <Alert variant="problem">{t("load-error")}</Alert>;
  if (!rows.length)
    return (
      <>
        <Alert>{t("no-sources")}</Alert>
        <Actions>
          <Button
            type="button"
            onClick={() => {
              location.hash = hashHref(selection.page, "connect");
            }}
          >
            {t("connect-source")}
          </Button>
        </Actions>
      </>
    );
  const multiple = rows.length > 1;
  return fieldMenu(
    ctx,
    t("choose-source"),
    fText(selected, "id"),
    [
      { value: "", label: multiple ? t("all-sources") : t("choose-source") },
      ...rows.map((row) => ({ value: fText(row, "id"), label: fText(row, "displayName") })),
    ],
    change,
    disabled,
    { hint: allSources ? t("all-sources-hint") : t("source-hint") },
  );
}
const hasRevision = (row: Row | undefined) => row?.supportsRevision === true;
type Selection = NonNullable<OperationDispatch["sourceSelection"]>;
function pickSelected(sources: readonly Row[] | null | undefined, selection: Selection, input: Row): Row | undefined {
  const id = fieldValue(input, selection.path);
  return sources?.find((row) => row.id === id);
}
function sourceSchema(schema: OperationDispatch, selection: Selection, selected: Row | undefined) {
  if (selected && hasRevision(selected)) return schema;
  return { ...schema, fields: schema.fields.filter(({ path }) => path[0] !== selection.path[0]) };
}
function sourceChange(state: FormState, selection: Selection) {
  return (id: string) => {
    const cleared = setField(state.input, selection.path.slice(0, -1), {});
    state.change(setField(cleared, selection.path, id || undefined));
  };
}
function singleSource(required: boolean, sources: readonly Row[] | null | undefined): string {
  return required && sources?.length === 1 ? fText(sources[0], "id") : "";
}
function resolveSourceIds(
  required: boolean,
  sources: readonly Row[] | null | undefined,
  currentId: Json,
): readonly string[] | undefined {
  if (!required || !sources || sources.length <= 1 || currentId) return undefined;
  return sources.map((row) => fText(row, "id")).filter(Boolean);
}
type SourceField = {
  schema: OperationDispatch;
  ready: boolean;
  sourceIds?: readonly string[];
  control?: Omit<ControlProps, "ctx" | "disabled">;
};

export function useSourceField(
  ctx: UiComponentContext,
  schema: OperationDispatch,
  state: FormState,
  required: boolean,
): SourceField {
  const selection = schema.sourceSelection;
  const sources = useSourceOptions(ctx, selection?.operation);
  const autoSelectedRef = useRef<string | undefined>(undefined);
  const currentId = selection ? fieldValue(state.input, selection.path) : undefined;
  const singleSourceId = singleSource(required, sources);
  const { input, change } = state;
  const selected = selection ? pickSelected(sources, selection, input) : undefined;
  useEffect(() => {
    if (!selection || !singleSourceId || selected) return;
    const key = `${selection.operation}:${singleSourceId}`;
    if (autoSelectedRef.current === key) return;
    autoSelectedRef.current = key;
    if (currentId) sourceChange({ input, change }, selection)(singleSourceId);
    else change(setField(input, selection.path, singleSourceId));
  }, [selection, singleSourceId, selected, currentId, input, change]);
  if (!selection) return { schema, ready: true };
  const sourceIds = resolveSourceIds(required, sources, currentId);
  return {
    schema: sourceSchema(schema, selection, selected),
    ready: !required || Boolean(selected) || sourceIds !== undefined,
    ...(sourceIds ? { sourceIds } : {}),
    control: {
      rows: sources,
      selection,
      selected,
      allSources: sourceIds !== undefined,
      change: sourceChange(state, selection),
    },
  };
}
