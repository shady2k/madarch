import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import {
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiCodeFrameProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiSkeletonProps,
  type UiStackProps,
  type UiTextProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  createLoadingState,
  isMidLineContinuation,
  languageFromPath,
  loadedRange,
  mergeGraphTextPage,
  parseGraphTextRequest,
  type FileTextState,
  type GraphTextContinuation,
  type GraphTextResponse,
} from "./text-state.ts";

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function readMeta(value: unknown): { readonly path?: string; readonly language?: string } {
  const outer = record(value);
  const entity = record(outer?.entity) ?? outer;
  const path = nonEmptyString(entity?.path);
  const language = nonEmptyString(entity?.language);
  return { ...(path ? { path } : {}), ...(language ? { language } : {}) };
}

function asGraphTextResponse(value: unknown): GraphTextResponse {
  const data = record(value);
  if (!data || data.status !== "found") return { status: "unknown" };
  return data as unknown as GraphTextResponse;
}

type SetState = (updater: (prev: FileTextState) => FileTextState) => void;

function fetchFileMeta(
  context: UiComponentContext,
  id: string,
  reqKey: string,
  signal: AbortSignal,
  setState: SetState,
) {
  if (!context.operations.some((op) => op.name === "file.get")) return;
  void context.invoke("file.get", { id }, signal).then(
    (res) => {
      if (signal.aborted) return;
      const meta = readMeta(res);
      setState((prev) =>
        prev.requestKey !== reqKey
          ? prev
          : { ...prev, path: meta.path ?? prev.path, language: meta.language ?? prev.language },
      );
    },
    () => undefined,
  );
}

function fetchTextPage(
  context: UiComponentContext,
  id: string,
  reqKey: string,
  next: GraphTextContinuation | undefined,
  signal: AbortSignal,
  setState: SetState,
  isMore: boolean,
) {
  void context.invoke("graph.text", parseGraphTextRequest(id, next), signal).then(
    (res) => {
      if (signal.aborted) return;
      setState((prev) =>
        prev.requestKey !== reqKey ? prev : mergeGraphTextPage(prev, asGraphTextResponse(res), next),
      );
    },
    () => {
      if (signal.aborted) return;
      setState((prev) =>
        prev.requestKey !== reqKey
          ? prev
          : isMore
            ? { ...prev, loadingMore: false, loadMoreError: true }
            : { ...prev, status: "error", loadingMore: false },
      );
    },
  );
}

function useLoadMoreAction(
  context: UiComponentContext,
  id: string | undefined,
  reqKey: string,
  state: FileTextState,
  loadMoreRef: { current: AbortController | null },
  setState: SetState,
) {
  return useCallback(() => {
    if (!id || state.requestKey !== reqKey || !state.continuation || state.loadingMore || state.capped) return;
    loadMoreRef.current?.abort();
    const ctrl = new AbortController();
    loadMoreRef.current = ctrl;
    const signal = AbortSignal.any([context.signal, ctrl.signal]);
    setState((prev) => (prev.requestKey !== reqKey ? prev : { ...prev, loadingMore: true, loadMoreError: false }));
    fetchTextPage(context, id, reqKey, state.continuation, signal, setState, true);
  }, [context.invoke, context.signal, id, reqKey, state, loadMoreRef, setState]);
}

function useFileText(context: UiComponentContext, id: string | undefined) {
  const reqKey = id ?? "";
  const [state, setState] = useState<FileTextState>(() => createLoadingState(reqKey));
  const [retryTick, setRetryTick] = useState(0);
  const loadMoreRef = useRef<AbortController | null>(null);

  useEffect(() => {
    loadMoreRef.current?.abort();
    loadMoreRef.current = null;
    if (!id) {
      setState({ ...createLoadingState(""), status: "empty" });
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([context.signal, ctrl.signal]);
    setState(createLoadingState(reqKey));
    fetchFileMeta(context, id, reqKey, signal, setState);
    fetchTextPage(context, id, reqKey, undefined, signal, setState, false);
    return () => {
      ctrl.abort();
      loadMoreRef.current?.abort();
      loadMoreRef.current = null;
    };
  }, [context.invoke, context.operations, context.signal, id, reqKey, retryTick]);

  const loadMore = useLoadMoreAction(context, id, reqKey, state, loadMoreRef, setState);
  const retry = useCallback(() => {
    setRetryTick((n) => n + 1);
  }, []);
  return { state: state.requestKey === reqKey ? state : createLoadingState(reqKey), loadMore, retry };
}

function SourceLoading({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Skeleton = context.component<UiSkeletonProps>("ui.skeleton");
  const Stack = context.component<UiStackProps>("ui.stack");
  const Text = context.component<UiTextProps>("ui.text");
  return (
    <Stack gap={2} data-source-state="loading">
      <Text size="meta" tone="muted">
        {t("source-loading")}
      </Text>
      <Skeleton label={t("source-loading")} />
    </Stack>
  );
}

function SourceError({
  context,
  onRetry,
}: {
  readonly context: UiComponentContext;
  readonly onRetry: () => void;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  const Stack = context.component<UiStackProps>("ui.stack");
  return (
    <Stack gap={2} data-source-state="error">
      <Alert variant="problem">{t("source-error")}</Alert>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {t("source-retry")}
        </Button>
      </div>
    </Stack>
  );
}

function SourceStatus({
  context,
  state,
  onRetry,
}: {
  readonly context: UiComponentContext;
  readonly state: FileTextState;
  readonly onRetry: () => void;
}): ReactElement | null {
  if (state.status === "loading") return <SourceLoading context={context} />;
  if (state.status === "error") return <SourceError context={context} onRetry={onRetry} />;
  if (state.status === "empty") {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return (
      <div data-source-state="empty">
        <Alert variant="default">{t("source-empty")}</Alert>
      </div>
    );
  }
  return null;
}

function rangeSummary(state: FileTextState): string | undefined {
  const range = loadedRange(state.lines);
  if (!range) return undefined;
  if (typeof state.totalLines === "number") {
    return t("source-range-of", { from: String(range.from), to: String(range.to), total: String(state.totalLines) });
  }
  return t("source-range", { from: String(range.from), to: String(range.to) });
}

function loadButtonLabel(state: FileTextState): string {
  if (state.loadingMore) return t("source-loading");
  return isMidLineContinuation(state.continuation) ? t("source-load-line-more") : t("source-load-more");
}

function FooterMeta({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: FileTextState;
}): ReactElement {
  const Stack = context.component<UiStackProps>("ui.stack");
  const Text = context.component<UiTextProps>("ui.text");
  const summary = rangeSummary(state);
  return (
    <Stack row wrap align="center" gap={2}>
      {summary ? (
        <Text size="meta" tone="muted" tabular>
          {summary}
        </Text>
      ) : null}
      {state.capped && state.truncated ? (
        <Text size="meta" tone="muted">
          {t("source-capped")}
        </Text>
      ) : null}
      {state.loadMoreError ? (
        <Text size="meta" tone="muted">
          {t("source-load-more-error")}
        </Text>
      ) : null}
    </Stack>
  );
}

function SourceFooter({
  context,
  state,
  onLoadMore,
}: {
  readonly context: UiComponentContext;
  readonly state: FileTextState;
  readonly onLoadMore: () => void;
}): ReactElement | null {
  const showButton = state.truncated && !state.capped;
  if (!loadedRange(state.lines) && !showButton && !state.loadMoreError) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  const Stack = context.component<UiStackProps>("ui.stack");
  return (
    <Stack row wrap align="center" justify="between" gap={2} data-source-footer="">
      <FooterMeta context={context} state={state} />
      {showButton ? (
        <Button type="button" variant="outline" size="sm" disabled={state.loadingMore} onClick={onLoadMore}>
          {loadButtonLabel(state)}
        </Button>
      ) : null}
    </Stack>
  );
}

export default function FileSourceComponent({ context }: UiReactComponentProps): ReactElement {
  const { state, loadMore, retry } = useFileText(context, context.objectCard?.id);
  const Stack = context.component<UiStackProps>("ui.stack");
  if (state.status !== "ready") {
    return (
      <section data-region="file-source">
        <SourceStatus context={context} state={state} onRetry={retry} />
      </section>
    );
  }
  const CodeFrame = context.component<UiCodeFrameProps>("ui.code-frame");
  const language = state.language ?? languageFromPath(state.path);
  const title = state.path ?? language;
  return (
    <section data-region="file-source" data-source-state="ready">
      <Stack gap={2}>
        <CodeFrame
          lines={state.lines.map((line) => ({ number: line.number, text: line.text }))}
          lineNumbers
          {...(language ? { language } : {})}
          {...(title ? { title } : {})}
          copy={state.lines.map((line) => line.text).join("\n")}
        />
        <SourceFooter context={context} state={state} onLoadMore={loadMore} />
      </Stack>
    </section>
  );
}
