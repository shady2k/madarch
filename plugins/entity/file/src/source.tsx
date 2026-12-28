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
  mergeFileSourcePage,
  parseFileSourceRequest,
  type FileSourceResponse,
  type FileTextState,
  type GraphTextContinuation,
} from "./text-state.ts";

function asFileSourceResponse(value: unknown): FileSourceResponse {
  const data = record(value);
  if (!data) return { status: "missing" };
  const status = data.status;
  if (status === "found" || status === "binary" || status === "too_large" || status === "missing") {
    return data as unknown as FileSourceResponse;
  }
  return { status: "missing" };
}

type SetState = (updater: (prev: FileTextState) => FileTextState) => void;

function fetchTextPage(
  context: UiComponentContext,
  id: string,
  reqKey: string,
  next: GraphTextContinuation | undefined,
  signal: AbortSignal,
  setState: SetState,
  isMore: boolean,
  onRevisionChanged?: () => void,
) {
  void context.invoke("file-source.read", parseFileSourceRequest(id, next), signal).then(
    (res) => {
      if (signal.aborted) return;
      const rev = { changed: false };
      setState((prev) => {
        if (prev.requestKey !== reqKey) return prev;
        const merged = mergeFileSourcePage(prev, asFileSourceResponse(res), next);
        rev.changed = Boolean(merged.revisionChanged);
        return merged;
      });
      if (rev.changed) onRevisionChanged?.();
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
  onRevisionChanged: () => void,
) {
  return useCallback(() => {
    if (!id || state.requestKey !== reqKey || !state.continuation || state.loadingMore || state.capped) return;
    loadMoreRef.current?.abort();
    const ctrl = new AbortController();
    loadMoreRef.current = ctrl;
    const signal = AbortSignal.any([context.signal, ctrl.signal]);
    setState((prev) => (prev.requestKey !== reqKey ? prev : { ...prev, loadingMore: true, loadMoreError: false }));
    fetchTextPage(context, id, reqKey, state.continuation, signal, setState, true, onRevisionChanged);
  }, [context.invoke, context.signal, id, reqKey, state, loadMoreRef, setState, onRevisionChanged]);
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
    fetchTextPage(context, id, reqKey, undefined, signal, setState, false);
    return () => {
      ctrl.abort();
      loadMoreRef.current?.abort();
      loadMoreRef.current = null;
    };
  }, [context.invoke, context.signal, id, reqKey, retryTick]);

  const retry = useCallback(() => {
    setRetryTick((n) => n + 1);
  }, []);
  const loadMore = useLoadMoreAction(context, id, reqKey, state, loadMoreRef, setState, retry);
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
  const Alert = context.component<UiAlertProps>("ui.alert");
  if (state.status === "binary") {
    return (
      <div data-source-state="binary">
        <Alert variant="default">{t("source-binary")}</Alert>
      </div>
    );
  }
  if (state.status === "too_large") {
    return (
      <div data-source-state="too_large">
        <Alert variant="default">{t("source-too-large")}</Alert>
      </div>
    );
  }
  if (state.status === "empty") {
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
  const language = languageFromPath(state.path) ?? state.language;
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
