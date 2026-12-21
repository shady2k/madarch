import { useEffect, useState } from "react";
import { type UiComponentContext } from "@madarch/contract-ui";
import { projectionCapabilities, viewOptions } from "./projection.ts";

export function urlParams(): URLSearchParams {
  return new URLSearchParams(location.hash.split("?")[1]);
}

export function updateParams(params: URLSearchParams): void {
  const [path = ""] = location.hash.split("?");
  const search = params.toString();
  history.replaceState(history.state, "", search ? `${path}?${search}` : path);
}

function useSchema(context: UiComponentContext, prefix: string): unknown {
  const [schema, setSchema] = useState<unknown>(undefined);
  useEffect(() => {
    const operation = `${prefix}.schema`;
    if (!context.operations.some(({ name }) => name === operation)) return;
    let active = true;
    void context
      .invoke(operation, {}, context.signal)
      .then((result) => {
        if (active) setSchema(result);
      })
      .catch(() => {
        if (active) setSchema(null);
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

export function useProjection(context: UiComponentContext, prefix: string) {
  const schema = useSchema(context, prefix);
  const [params, setParams] = useState(urlParams);
  useEffect(() => {
    const sync = () => {
      setParams(urlParams());
    };
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  const caps = projectionCapabilities(prefix, schema);
  const views = viewOptions(caps);
  const requestedView = params.get("view");
  const matchedView = views.find((item) => item === requestedView);
  const explicitView = matchedView !== undefined;
  const view = matchedView ?? "list";
  const column = fieldPreference(params, "column", caps.columns);
  const measure = fieldPreference(params, "measure", caps.measures);
  const related = caps.relationKey ? (params.get("related") ?? "") : "";
  const change = (key: "view" | "column" | "measure" | "related", value: string) => {
    const next = urlParams();
    if (value) next.set(key, value);
    else next.delete(key);
    updateParams(next);
    setParams(next);
  };
  const pending =
    schema === undefined &&
    context.operations.some(({ name }) => name === `${prefix}.schema`) &&
    (params.has("related") || params.has("view"));
  return { caps, views, view, explicitView, column, measure, related, pending, change };
}

export type Projection = ReturnType<typeof useProjection>;
