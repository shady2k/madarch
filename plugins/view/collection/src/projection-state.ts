import { useEffect, useRef, useState } from "react";
import { hashHref, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { projectionCapabilities, viewOptions } from "./projection.ts";

export const urlParams = (): URLSearchParams => new URLSearchParams(location.hash.split("?")[1]);

export function updateParams(params: URLSearchParams): void {
  const [path = ""] = location.hash.split("?");
  const search = params.toString();
  history.replaceState(history.state, "", search ? `${path}?${search}` : path);
}

export const isAborted = (err: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (typeof err === "object" && err !== null && "name" in err && err.name === "AbortError");

function useSchema(context: UiComponentContext, prefix: string): unknown {
  const [schema, setSchema] = useState<unknown>(undefined);
  useEffect(() => {
    const operation = `${prefix}.schema`;
    if (context.signal.aborted || !context.operations.some(({ name }) => name === operation)) return;
    let active = true;
    void context
      .invoke(operation, {}, context.signal)
      .then((result) => {
        if (active && !context.signal.aborted) setSchema(result);
      })
      .catch((err: unknown) => {
        if (active && !isAborted(err, context.signal)) setSchema(null);
      });
    return () => {
      active = false;
    };
  }, [context, prefix]);
  return schema;
}

function fieldPreference(params: URLSearchParams, key: string, fields: readonly { name: string }[]): string {
  const selected = params.get(key);
  return fields.find(({ name }) => name === selected)?.name ?? fields[0]?.name ?? "";
}

function isDesktopViewport(): boolean {
  return typeof window === "undefined" || typeof window.matchMedia !== "function"
    ? true
    : window.matchMedia("(min-width: 700px)").matches;
}

type AutoHashRef = { current: string | null };

function useAutoBoardView(
  active: boolean,
  operation: string | undefined,
  autoHashRef: AutoHashRef,
  setParams: (next: URLSearchParams) => void,
  setAutoBoard: (value: boolean) => void,
): void {
  useEffect(() => {
    if (!active || !operation || location.hash.split("?", 1)[0] !== hashHref("collection", operation)) return;
    const next = urlParams();
    if (next.has("view")) return;
    next.set("view", "board");
    updateParams(next);
    autoHashRef.current = location.hash;
    setAutoBoard(true);
    setParams(next);
  }, [active, operation, autoHashRef, setParams, setAutoBoard]);
}

function useProjectionParams(autoHashRef: AutoHashRef, setAutoBoard: (value: boolean) => void) {
  const [params, setParams] = useState(urlParams);
  useEffect(() => {
    const sync = () => {
      if (autoHashRef.current === location.hash) return;
      autoHashRef.current = null;
      setAutoBoard(false);
      setParams(urlParams());
    };
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
    };
  }, [autoHashRef, setAutoBoard]);
  return [params, setParams] as const;
}

function resolveViewState(
  views: ReturnType<typeof viewOptions>,
  params: URLSearchParams,
  autoBoard: boolean,
  preferBoard: boolean,
) {
  const requestedView = params.get("view");
  const matchedView = views.find((item) => item === requestedView);
  const explicitView = matchedView !== undefined && !(autoBoard && matchedView === "board");
  const view = matchedView ?? (preferBoard ? "board" : "list");
  return { view, explicitView };
}

function deriveProjectionMeta(
  context: UiComponentContext,
  prefix: string,
  schema: unknown,
  params: URLSearchParams,
  persistDefault: boolean,
) {
  const caps = projectionCapabilities(prefix, schema);
  const views = viewOptions(caps);
  const desktop = isDesktopViewport();
  const hasSchemaOp = context.operations.some(({ name }) => name === `${prefix}.schema`);
  const needsSchema = params.has("related") || params.has("view") || (persistDefault && desktop);
  const pending = schema === undefined && hasSchemaOp && needsSchema;
  const preferBoard = persistDefault && desktop && views.includes("board");
  return { caps, views, pending, preferBoard };
}

function makeProjectionChanger(
  autoHashRef: AutoHashRef,
  setAutoBoard: (value: boolean) => void,
  setParams: (next: URLSearchParams) => void,
) {
  return (key: "view" | "column" | "measure" | "related", value: string) => {
    const next = urlParams();
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === "view") {
      autoHashRef.current = null;
      setAutoBoard(false);
    }
    updateParams(next);
    setParams(next);
  };
}

export function useProjection(context: UiComponentContext, prefix: string, operation?: string) {
  const schema = useSchema(context, prefix);
  const [autoBoard, setAutoBoard] = useState(false);
  const autoHashRef = useRef<string | null>(null);
  const [params, setParams] = useProjectionParams(autoHashRef, setAutoBoard);
  const persistDefault = operation !== undefined;
  const { caps, views, pending, preferBoard } = deriveProjectionMeta(context, prefix, schema, params, persistDefault);
  useAutoBoardView(!pending && preferBoard && !params.has("view"), operation, autoHashRef, setParams, setAutoBoard);
  const { view, explicitView } = resolveViewState(views, params, autoBoard, preferBoard);
  const column = fieldPreference(params, "column", caps.columns);
  const measure = fieldPreference(params, "measure", caps.measures);
  const related = caps.relationKey ? (params.get("related") ?? "") : "";
  const change = makeProjectionChanger(autoHashRef, setAutoBoard, setParams);
  return { caps, views, view, explicitView, column, measure, related, pending, change };
}

export function restoreSheetFocus(event: Event, getTarget?: () => HTMLElement | null): void {
  const target = getTarget?.();
  if (!target?.isConnected) return;
  event.preventDefault();
  target.focus();
}

export function visibleViewTrigger(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  const desktop = isDesktopViewport();
  const [first, second] = desktop ? ["view-menu", "view-menu-mobile"] : ["view-menu-mobile", "view-menu"];
  return (
    root.querySelector<HTMLElement>(`[data-testid='${first}']`) ??
    root.querySelector<HTMLElement>(`[data-testid='${second}']`)
  );
}

export const ABOUT_VIEW_OPTION = "__about__";
export const activeFilterCount = (facets: Readonly<Record<string, string>>, related: string) =>
  Object.values(facets).filter(Boolean).length + Number(Boolean(related));
export const filterAriaLabel = (base: string, count: number) => (count > 0 ? `${base} (${String(count)})` : base);
export const viewMenuOptions = (p: Projection) => {
  const labels = { list: t("list"), board: t("board"), tree: t("tree"), treemap: t("treemap") };
  return [
    ...p.views.map((id) => ({ value: id, label: labels[id] })),
    { value: ABOUT_VIEW_OPTION, label: t("about-view") },
  ];
};

export type Projection = ReturnType<typeof useProjection>;
