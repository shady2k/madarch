import { translationWriteOperation } from "./translation-write.ts";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import {
  selectLayout,
  type LayoutAvailable,
  type UiAlertProps,
  type UiPageLoadingProps,
  type UiComponentContext,
  type UiObjectCardContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import type { ObjectEditActions } from "./edit-actions.tsx";
import { BaseLayoutView, CustomLayoutView, LayoutErrorBoundary, PageFallbackAlert } from "./layout-renderer.tsx";
import { t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { useReaderRole } from "./role-regions.tsx";
import { usePendingWriteStore, type PendingWriteStore } from "./pending-write.ts";
import { usePendingEditStore, type PendingEditStore } from "./object-edit.tsx";
import { computeAvailable, useObjectLoader, useReadingLanguage, useTitleSync } from "./use-object-model.ts";

function layoutCacheKey(loaded: LoadedObjectModel, available: LayoutAvailable): string {
  const { model } = loaded;
  const exts = [...available.extensions].sort().join(",");
  const fmts = [...available.formats].sort().join(",");
  return `${model.ref.entityKind}:${model.ref.id}:${String(model.revision)}:${model.schema.layout?.version ?? "base"}:${exts}:${fmts}`;
}

function makeCardContext(
  loaded: LoadedObjectModel,
  operations: UiComponentContext["operations"],
  reload: () => void,
): UiObjectCardContext {
  const { model } = loaded;
  return {
    entityKind: model.ref.entityKind,
    id: model.ref.id,
    revision: model.revision,
    availableOperations: operations.map((o) => o.name),
    reload,
  };
}

function LayoutSwitch(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly available: LayoutAvailable;
  readonly layoutKey: string;
  readonly failedKey: string | null;
  readonly card: UiObjectCardContext;
  readonly actions: ObjectEditActions;
  readonly role?: ReturnType<typeof useReaderRole>;
  readonly onFallback: () => void;
}): ReactElement {
  const { context, loaded, available, layoutKey, failedKey, card, actions, role, onFallback } = p;
  const selection = useMemo(() => selectLayout(loaded.model.schema, available), [loaded.model.schema, available]);
  const baseProps = { context, model: loaded.model, binding: loaded.binding, actions, role, card };
  const baseView = <BaseLayoutView {...baseProps} showBlockExtensions={selection.kind !== "custom"} />;
  if (selection.kind !== "custom" || failedKey === layoutKey) return baseView;
  return (
    <LayoutErrorBoundary resetKey={layoutKey} onError={onFallback} fallback={baseView}>
      <CustomLayoutView
        layout={selection.layout}
        available={available}
        context={context}
        model={loaded.model}
        binding={loaded.binding}
        card={card}
        actions={actions}
        role={role}
        onFallback={onFallback}
      />
    </LayoutErrorBoundary>
  );
}

function useEditActions(
  context: UiComponentContext,
  loaded: LoadedObjectModel,
  pendingEdits: PendingEditStore,
  pendingRelations: PendingWriteStore,
  onReload: () => void,
): ObjectEditActions {
  const [editing, setEditing] = useState(false);
  const canEditObject = loaded.binding.canUpdate;
  const tr = loaded.translation;
  const canWriteTranslation =
    context.operations.some((op) => op.name === translationWriteOperation(loaded.prefix).name) &&
    Boolean(tr.targetLang) &&
    tr.status !== "none" &&
    tr.status !== "disabled" &&
    tr.translatableFields.length > 0;
  const canEdit = canEditObject || canWriteTranslation;
  return useMemo(
    () => ({
      loaded,
      pendingEdits,
      pendingRelations,
      canEdit,
      canEditObject,
      canWriteTranslation,
      editing,
      onToggleEdit: () => {
        setEditing((v) => !v);
      },
      onCloseEdit: () => {
        setEditing(false);
      },
      onChanged: onReload,
    }),
    [loaded, pendingEdits, pendingRelations, canEdit, canEditObject, canWriteTranslation, editing, onReload],
  );
}

function RenderedObject(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly pendingEdits: PendingEditStore;
  readonly pendingRelations: PendingWriteStore;
  readonly onReload: () => void;
}): ReactElement {
  const { context, loaded, pendingEdits, pendingRelations, onReload } = p;
  const [kind, ops] = [loaded.model.ref.entityKind, context.operations];
  const available = useMemo(() => computeAvailable(context, kind), [context, kind]);
  const layoutKey = layoutCacheKey(loaded, available);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const card = useMemo(() => makeCardContext(loaded, ops, onReload), [loaded, ops, onReload]);
  const actions = useEditActions(context, loaded, pendingEdits, pendingRelations, onReload);
  const role = useReaderRole(context);
  return (
    <LayoutErrorBoundary
      resetKey={`base:${layoutKey}`}
      onError={() => {}}
      fallback={<PageFallbackAlert context={context} />}
    >
      <LayoutSwitch
        context={context}
        loaded={loaded}
        available={available}
        layoutKey={layoutKey}
        failedKey={failedKey}
        card={card}
        actions={actions}
        role={role}
        onFallback={() => {
          setFailedKey(layoutKey);
        }}
      />
    </LayoutErrorBoundary>
  );
}

export default function ObjectPage({ context }: UiReactComponentProps): ReactElement {
  const ref = context.activeTarget?.kind === "object" ? context.activeTarget.ref : undefined;
  const pendingEdits = usePendingEditStore();
  const pendingRelations = usePendingWriteStore();
  const [reloadTick, setReloadTick] = useState(0);
  const onReload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  const readingLang = useReadingLanguage();
  const { loaded, error } = useObjectLoader(context, ref, reloadTick, readingLang);
  useTitleSync(context, ref, loaded?.model.title, error);
  if (!ref || error) {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{error ?? t("object-unavailable")}</Alert>;
  }
  if (!loaded) {
    const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
    return <PageLoading label={t("loading")} variant="strip" />;
  }
  return (
    <>
      <DependencyWarning context={context} loaded={loaded} />
      <RenderedObject
        context={context}
        loaded={loaded}
        pendingEdits={pendingEdits}
        pendingRelations={pendingRelations}
        onReload={onReload}
      />
    </>
  );
}

function DependencyWarning({
  context,
  loaded,
}: {
  context: UiReactComponentProps["context"];
  loaded: LoadedObjectModel;
}) {
  if (!loaded.hasMissingDependencies) return null;
  const Alert = context.component<UiAlertProps>("ui.alert");
  return <Alert variant="warning">{t("missing-dependencies")}</Alert>;
}
