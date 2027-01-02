import { workspaceUpdateNavigationOperation } from "@madarch/contract-workspace-state";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  NAVIGATION_PINS_EVENT,
  defaultWorkspaceNavigation,
  navigationViewKey,
  parseNavigationPins,
  readNavigationPins,
  type UiComponentContext,
  type UiNavigationPinScope,
  type UiNavigationSnapshot,
  type UiNavigationStorage,
  type UiPageHeaderProps,
  type UiWorkspaceNavigationStatus,
  type UiWorkspaceNavigationProps,
  type UiWorkspaceNavigationViewOption,
  type WorkspaceNavigation,
} from "@madarch/contract-ui";
import { SECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";
import { buildNavigationOptions, unavailableView, useCollectionLabels } from "./navigation-options.ts";

type Feedback = NonNullable<UiWorkspaceNavigationProps["status"]>;

const SAVED_FLASH_PREFIX = "madarch.settings.navigation.saved:";

function flashKey(workspaceId: string): string {
  return `${SAVED_FLASH_PREFIX}${workspaceId}`;
}

function takeSavedNotice(workspaceId: string): Feedback | undefined {
  if (typeof sessionStorage === "undefined") return undefined;
  try {
    if (sessionStorage.getItem(flashKey(workspaceId)) !== "1") return undefined;
    sessionStorage.removeItem(flashKey(workspaceId));
    return { tone: "success", message: t("navigation-saved") };
  } catch {
    return undefined;
  }
}

function rememberSavedNotice(workspaceId: string): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(flashKey(workspaceId), "1");
  } catch {
    /* Restricted storage does not block saving. */
  }
}

function browserStorage(): UiNavigationStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function usePinnedRaw(scope: UiNavigationPinScope): string {
  const [raw, setRaw] = useState(() => readNavigationPins(browserStorage(), scope));
  useEffect(() => {
    const sync = (): void => {
      setRaw(readNavigationPins(browserStorage(), scope));
    };
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener(NAVIGATION_PINS_EVENT, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(NAVIGATION_PINS_EVENT, sync);
    };
  }, [scope]);
  return raw;
}

function NavigationUnavailable({
  context,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly headingId: string;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <section className={SECTION_CLS}>
      <PageHeader id={headingId} title={t("navigation")} description={t("navigation-desc")} className="mb-2.5" />
      <p className="text-small text-muted">{t("navigation-unavailable")}</p>
    </section>
  );
}

function useNavigationSave({
  context,
  draft,
  saved,
  workspaceId,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly draft: WorkspaceNavigation;
  readonly saved: WorkspaceNavigation;
  readonly workspaceId: string;
  readonly onSaved: (next: WorkspaceNavigation) => void;
}) {
  const [feedback, setFeedback] = useState<Feedback | undefined>(() => takeSavedNotice(workspaceId));
  const [saving, setSaving] = useState(false);
  const canEdit = context.operations.some(({ name }) => name === workspaceUpdateNavigationOperation.name);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const save = async (): Promise<void> => {
    if (!canEdit || saving || !dirty) return;
    setSaving(true);
    const submitted = draft;
    const outcome = await workspaceUpdateNavigationOperation
      .call({ invoke: (name, input) => context.invoke(name, input, context.signal) }, submitted)
      .catch(() => false);
    setSaving(false);
    if (!outcome) {
      setFeedback({ tone: "error", message: t("navigation-save-failed") });
      return;
    }
    rememberSavedNotice(workspaceId);
    setFeedback({ tone: "success", message: t("navigation-saved") });
    onSaved(submitted);
  };
  const clearFeedback = (): void => {
    setFeedback(undefined);
  };
  return { canEdit, dirty, saving, feedback, save, clearFeedback };
}

type EditorProps = {
  readonly context: UiComponentContext;
  readonly snapshot: UiNavigationSnapshot;
  readonly workspaceId: string;
  readonly counts?: ReadonlyMap<string, number>;
  readonly onSaved: () => void;
  readonly headingId: string;
};

function pinnedViewOptions(
  context: UiComponentContext,
  pinsRaw: string,
  views: readonly UiWorkspaceNavigationViewOption[],
): readonly UiWorkspaceNavigationViewOption[] {
  const entries = parseNavigationPins(pinsRaw);
  if (!entries.length) return [];
  const byKey = new Map(views.map((view) => [navigationViewKey(view), view]));
  return entries.map((pin) => byKey.get(navigationViewKey(pin)) ?? unavailableView(context, pin));
}

function useNavigationEditorState({
  context,
  snapshot,
  workspaceId,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly snapshot: UiNavigationSnapshot;
  readonly workspaceId: string;
  readonly onSaved: () => void;
}) {
  const collectionLabels = useCollectionLabels(context);
  const options = useMemo(
    () => buildNavigationOptions(context, snapshot.navigation, collectionLabels),
    [context, snapshot.navigation, collectionLabels],
  );
  const initial = useMemo(
    () => snapshot.navigation ?? defaultWorkspaceNavigation(options.pages, options.views, context.operations),
    [snapshot.navigation, options, context.operations],
  );
  const scope = useMemo<UiNavigationPinScope>(
    () => ({ workspaceId, principalId: snapshot.principalId }),
    [workspaceId, snapshot.principalId],
  );
  const pinsRaw = usePinnedRaw(scope);
  const pinned = useMemo(() => pinnedViewOptions(context, pinsRaw, options.views), [context, pinsRaw, options.views]);
  const [saved, setSaved] = useState<WorkspaceNavigation>(initial);
  const [draft, setDraft] = useState<WorkspaceNavigation>(initial);
  useEffect(() => {
    setSaved(initial);
    setDraft(initial);
  }, [initial]);
  const commit = (next: WorkspaceNavigation): void => {
    setSaved(next);
    onSaved();
  };
  const state = useNavigationSave({ context, draft, saved, workspaceId, onSaved: commit });
  return { saved, draft, setDraft, options, pinned, state };
}

function NavigationEditor(props: EditorProps): ReactElement {
  const PageHeader = props.context.component<UiPageHeaderProps>("ui.page-header");
  const Navigation = props.context.component<UiWorkspaceNavigationProps>("ui.workspace-navigation");
  const editor = useNavigationEditorState({
    context: props.context,
    snapshot: props.snapshot,
    workspaceId: props.workspaceId,
    onSaved: props.onSaved,
  });
  const status: UiWorkspaceNavigationStatus | undefined = editor.state.feedback;
  return (
    <section className={SECTION_CLS}>
      <PageHeader id={props.headingId} title={t("navigation")} description={t("navigation-desc")} className="mb-2.5" />
      <Navigation
        pages={editor.options.pages}
        views={editor.options.views}
        value={editor.draft}
        pinnedViews={editor.pinned}
        disabled={!editor.state.canEdit}
        dirty={editor.state.dirty}
        saving={editor.state.saving}
        onChange={editor.setDraft}
        onSave={() => {
          void editor.state.save();
        }}
        onReset={() => {
          editor.setDraft(editor.saved);
          editor.state.clearFeedback();
        }}
        {...(props.counts ? { counts: props.counts } : {})}
        {...(status ? { status } : {})}
      />
    </section>
  );
}

const EMPTY_COUNTS: ReadonlyMap<string, number> = new Map();

export function WorkspaceNavigationSection({
  context,
  workspaceId,
  counts,
  onSaved,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly workspaceId?: string;
  readonly counts?: ReadonlyMap<string, number>;
  readonly onSaved: () => void;
  readonly headingId: string;
}): ReactElement {
  const snapshot = context.navigation;
  const resolvedWorkspaceId = snapshot?.workspaceId || workspaceId;
  if (!snapshot || !resolvedWorkspaceId) {
    return <NavigationUnavailable context={context} headingId={headingId} />;
  }
  return (
    <NavigationEditor
      context={context}
      snapshot={snapshot}
      workspaceId={resolvedWorkspaceId}
      counts={counts ?? EMPTY_COUNTS}
      onSaved={onSaved}
      headingId={headingId}
    />
  );
}
