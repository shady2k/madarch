import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { localization } from "@madarch/contract-i18n";
import type {
  UiAlertProps,
  UiComponentContext,
  UiDiagramFrameProps,
  UiPageLoadingProps,
  UiTextProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { catalogTypeHref, type CatalogEntry } from "./model.ts";

interface ServerDiagramNode {
  readonly id: string;
  readonly renderId: string;
  readonly kind: "type" | "group";
  readonly label: string;
  readonly areaId: string;
  readonly areaLabel: string;
  readonly prefix?: string;
}

interface ServerDiagramGroup {
  readonly id: string;
  readonly renderId: string;
  readonly areaId: string;
  readonly expanded: boolean;
}

interface ServerDiagramEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly fromRenderId: string;
  readonly toRenderId: string;
}

interface ServerDiagramEngine {
  readonly id: string;
  readonly label: string;
  readonly format: string;
  readonly source: string;
}

interface ServerDiagramSummary {
  readonly areaCount: number;
  readonly typeCount: number;
  readonly edgeCount: number;
  readonly layers: number;
}

interface ServerDiagramResponse {
  readonly summary: ServerDiagramSummary;
  readonly engines: readonly ServerDiagramEngine[];
  readonly nodes: readonly ServerDiagramNode[];
  readonly groups: readonly ServerDiagramGroup[];
  readonly edges: readonly ServerDiagramEdge[];
}

interface Props {
  readonly context: UiComponentContext;
  readonly entries: readonly CatalogEntry[];
  readonly allEntries: readonly CatalogEntry[];
  readonly scopeLabel: string;
  readonly scopeKey: string;
  readonly onInspect?: (entry: CatalogEntry) => void;
}

type ActivateBinding = {
  readonly type: "participant" | "message" | "node" | "group" | "edge" | "fragment";
  readonly id: string;
};

function summaryText(summary: ServerDiagramSummary): string {
  return t("dependency-summary", {
    kinds: summary.typeCount
      ? t("dependency-kinds", { count: summary.typeCount })
      : t("dependency-areas", { count: summary.areaCount }),
    links: t("dependency-links", { count: summary.edgeCount }),
    layers: t("dependency-layers", { count: summary.layers }),
  });
}

function currentLocale(): "ru" | "en" {
  const lang = localization()?.language() ?? (typeof document !== "undefined" ? document.documentElement.lang : "ru");
  return lang.startsWith("en") ? "en" : "ru";
}

function isServerResponse(value: unknown): value is ServerDiagramResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ServerDiagramResponse>;
  return Array.isArray(candidate.engines) && Array.isArray(candidate.nodes) && Array.isArray(candidate.edges);
}

const shortRenderId = (rawId: string) => (rawId.includes(".") ? (rawId.split(".").pop() ?? rawId) : rawId);

function findMatchingGroup(response: ServerDiagramResponse, rawId: string) {
  const shortId = shortRenderId(rawId);
  return response.groups.find(
    (g) => g.renderId === rawId || g.renderId === shortId || g.id === rawId || g.areaId === rawId,
  );
}

function findMatchingNode(response: ServerDiagramResponse, rawId: string) {
  const shortId = shortRenderId(rawId);
  return response.nodes.find((n) => n.renderId === rawId || n.renderId === shortId || n.id === rawId);
}

function findEdgeTarget(response: ServerDiagramResponse, rawId: string) {
  const edge = response.edges.find(
    (e) => e.id === rawId || (rawId.includes(e.fromRenderId) && rawId.includes(e.toRenderId)),
  );
  return edge ? response.nodes.find((n) => n.id === edge.to) : undefined;
}

function dispatchTarget(
  target: { readonly kind: "type" | "group"; readonly areaId: string; readonly prefix?: string } | undefined,
  toggleGroup: (areaId: string) => void,
  navigateToType: (prefix: string | undefined) => void,
): void {
  if (!target) return;
  if (target.kind === "group") toggleGroup(target.areaId);
  else navigateToType(target.prefix);
}

function resolveDiagramAction(
  response: ServerDiagramResponse | undefined,
  binding: ActivateBinding,
  toggleGroup: (areaId: string) => void,
  navigateToType: (prefix: string | undefined) => void,
): void {
  if (!response) return;
  const group = findMatchingGroup(response, binding.id);
  if (group && (binding.type === "group" || !group.expanded)) {
    toggleGroup(group.areaId);
    return;
  }
  const node = findMatchingNode(response, binding.id);
  if (node) {
    dispatchTarget(node, toggleGroup, navigateToType);
    return;
  }
  if (binding.type === "edge") dispatchTarget(findEdgeTarget(response, binding.id), toggleGroup, navigateToType);
}

function buildFetchInput(scopeKey: string, expandedKey: string, visibleKey: string, locale: "ru" | "en") {
  return {
    scope: scopeKey,
    expandedGroups: expandedKey ? expandedKey.split(",") : [],
    locale,
    visiblePrefixes: visibleKey ? visibleKey.split(",") : [],
  };
}

function fetchDependencyDiagram(
  context: UiComponentContext,
  input: Record<string, unknown>,
  signal: AbortSignal,
  apply: (next?: ServerDiagramResponse) => void,
) {
  void context.invoke("catalog.dependencies", input, signal).then(
    (result) => {
      apply(isServerResponse(result) ? result : undefined);
    },
    () => {
      apply(undefined);
    },
  );
}

function useDependencyFetch(
  context: UiComponentContext,
  scopeKey: string,
  expandedKey: string,
  visibleKey: string,
  locale: "ru" | "en",
) {
  const [response, setResponse] = useState<ServerDiagramResponse>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const onAbort = () => {
      controller.abort();
    };
    context.signal.addEventListener("abort", onAbort, { once: true });
    setLoading(true);
    setError(false);
    const apply = (next?: ServerDiagramResponse) => {
      if (!active || controller.signal.aborted) return;
      setResponse(next);
      setError(!next);
      setLoading(false);
    };
    fetchDependencyDiagram(
      context,
      buildFetchInput(scopeKey, expandedKey, visibleKey, locale),
      controller.signal,
      apply,
    );
    return () => {
      active = false;
      context.signal.removeEventListener("abort", onAbort);
      controller.abort();
    };
  }, [context, scopeKey, expandedKey, locale, visibleKey]);
  return { response, error, loading };
}

function SummaryLine({
  context,
  summary,
}: {
  readonly context: UiComponentContext;
  readonly summary: ServerDiagramSummary;
}) {
  const text = summaryText(summary);
  if (!context.hasReactComponent?.("ui.text")) {
    return (
      <p className="m-0 tabular-nums text-small text-secondary" data-testid="catalog-dependency-summary">
        {text}
      </p>
    );
  }
  const Text = context.component<UiTextProps>("ui.text");
  return (
    <Text size="small" tone="secondary" tabular data-testid="catalog-dependency-summary">
      {text}
    </Text>
  );
}

function EmptyOrStatus({
  context,
  error,
  loading,
}: {
  readonly context: UiComponentContext;
  readonly error: boolean;
  readonly loading: boolean;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  if (error) return <Alert variant="problem">{t("dependency-load-failed")}</Alert>;
  if (loading) return <PageLoading label={t("dependency-loading")} variant="strip" />;
  return <Alert variant="default">{t("dependency-empty")}</Alert>;
}

function useCatalogTypeNavigator(
  context: UiComponentContext,
  allEntries: readonly CatalogEntry[],
  onInspect?: (entry: CatalogEntry) => void,
) {
  const entryByPrefix = useMemo(() => new Map(allEntries.map((entry) => [entry.prefix, entry])), [allEntries]);
  return useCallback(
    (prefix: string | undefined) => {
      const entry = prefix ? entryByPrefix.get(prefix) : undefined;
      if (!entry) return;
      const href = catalogTypeHref(context.pages, entry);
      if (href && typeof window !== "undefined") window.location.hash = href;
      else onInspect?.(entry);
    },
    [entryByPrefix, context.pages, onInspect],
  );
}

function useExpandedGroups(scopeKey: string) {
  const [expandedGroups, setExpandedGroups] = useState<readonly string[]>([]);
  useEffect(() => {
    setExpandedGroups([]);
  }, [scopeKey]);
  const toggleGroup = useCallback((areaId: string) => {
    setExpandedGroups((prev) => (prev.includes(areaId) ? prev.filter((id) => id !== areaId) : [...prev, areaId]));
  }, []);
  return { expandedKey: useMemo(() => [...expandedGroups].sort().join(","), [expandedGroups]), toggleGroup };
}

type DiagramCanvasProps = {
  readonly context: UiComponentContext;
  readonly response: ServerDiagramResponse;
  readonly title: string;
  readonly activeEngine: string;
  readonly onEngineChange: (engine: string) => void;
  readonly onActivate: (binding: ActivateBinding) => void;
};

function DiagramCanvas({
  context,
  response,
  title,
  activeEngine,
  onEngineChange,
  onActivate,
}: DiagramCanvasProps): ReactElement | null {
  const fallback = response.engines[0];
  if (!fallback || response.nodes.length === 0) return null;
  const Frame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
  return (
    <section
      className="flex min-h-[65vh] min-w-0 flex-1 flex-col gap-2"
      data-testid="catalog-dependency-diagram"
      data-state="ready"
    >
      <SummaryLine context={context} summary={response.summary} />
      <div className="min-h-0 min-w-0 flex-1">
        <Frame
          title={title}
          format={fallback.format}
          source={fallback.source}
          engines={response.engines}
          defaultEngine="likec4"
          activeEngine={activeEngine}
          onEngineChange={onEngineChange}
          defaultZoom="fit"
          hideTitle
          onActivate={onActivate}
        />
      </div>
    </section>
  );
}

function placeholderState(error: boolean, loading: boolean, hasResponse: boolean): "error" | "loading" | "empty" {
  if (error) return "error";
  if (loading && !hasResponse) return "loading";
  return "empty";
}

function isDiagramReady(
  error: boolean,
  response: ServerDiagramResponse | undefined,
): response is ServerDiagramResponse {
  return Boolean(!error && response && response.nodes.length > 0 && response.engines[0]);
}

export function CatalogDependencySection(p: Props): ReactElement | null {
  const { context, scopeKey, allEntries, entries, onInspect } = p;
  const [activeEngine, setActiveEngine] = useState<string>("likec4");
  const visibleKey = useMemo(() => entries.map((e) => e.prefix).join(","), [entries]);
  const { expandedKey, toggleGroup } = useExpandedGroups(scopeKey);
  const { response, error, loading } = useDependencyFetch(context, scopeKey, expandedKey, visibleKey, currentLocale());
  const navigateToType = useCatalogTypeNavigator(context, allEntries, onInspect);
  const handleActivate = useCallback(
    (binding: ActivateBinding) => {
      resolveDiagramAction(response, binding, toggleGroup, navigateToType);
    },
    [response, toggleGroup, navigateToType],
  );
  if (context.hasReactComponent?.("ui.diagram-frame") !== true) return null;
  if (isDiagramReady(error, response)) {
    return (
      <DiagramCanvas
        context={context}
        response={response}
        title={`${t("dependency-diagram")} · ${p.scopeLabel}`}
        activeEngine={activeEngine}
        onEngineChange={setActiveEngine}
        onActivate={handleActivate}
      />
    );
  }
  return (
    <section
      className="flex min-w-0 flex-1 flex-col gap-2"
      data-testid="catalog-dependency-diagram"
      data-state={placeholderState(error, loading, Boolean(response))}
    >
      <EmptyOrStatus context={context} error={error} loading={loading && !response} />
    </section>
  );
}
