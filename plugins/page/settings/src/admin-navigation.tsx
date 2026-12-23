import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  invokeFormWrite,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiWorkspaceNavigationStatus,
  type UiWorkspaceNavigationProps,
  type WorkspaceNavigation,
} from "@madarch/contract-ui";
import { SECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";
import type { NavigationInfo } from "./navigation-data.ts";
import { buildNavigationOptions } from "./navigation-options.ts";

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

function NavigationUnavailable({ context }: { readonly context: UiComponentContext }): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <section className={SECTION_CLS}>
      <PageHeader variant="section" title={t("navigation")} description={t("navigation-desc")} className="mb-2.5" />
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
  readonly onSaved: () => void;
}) {
  const [feedback, setFeedback] = useState<Feedback | undefined>(() => takeSavedNotice(workspaceId));
  const [saving, setSaving] = useState(false);
  const canEdit = context.operations.some(({ name }) => name === "workspace.update-navigation");
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const save = async (): Promise<void> => {
    if (!canEdit || saving || !dirty) return;
    setSaving(true);
    const outcome = await invokeFormWrite(() => context.invoke("workspace.update-navigation", draft, context.signal));
    setSaving(false);
    if (outcome !== "committed") {
      setFeedback({ tone: "error", message: t("navigation-save-failed") });
      return;
    }
    rememberSavedNotice(workspaceId);
    setFeedback({ tone: "success", message: t("navigation-saved") });
    onSaved();
  };
  const clearFeedback = (): void => {
    setFeedback(undefined);
  };
  return { canEdit, dirty, saving, feedback, save, clearFeedback };
}

type EditorProps = {
  readonly context: UiComponentContext;
  readonly info: NavigationInfo;
  readonly onSaved: () => void;
};

function useNavigationEditorState({ context, info, onSaved }: EditorProps) {
  const [saved, setSaved] = useState<WorkspaceNavigation>(info.navigation);
  const [draft, setDraft] = useState<WorkspaceNavigation>(info.navigation);
  useEffect(() => {
    setSaved(info.navigation);
  }, [info]);
  const options = useMemo(() => buildNavigationOptions(context, info), [context, info]);
  const commit = (): void => {
    setSaved(draft);
    onSaved();
  };
  const state = useNavigationSave({ context, draft, saved, workspaceId: info.workspaceId, onSaved: commit });
  return { saved, draft, setDraft, options, state };
}

function NavigationEditor(props: EditorProps): ReactElement {
  const PageHeader = props.context.component<UiPageHeaderProps>("ui.page-header");
  const Navigation = props.context.component<UiWorkspaceNavigationProps>("ui.workspace-navigation");
  const { saved, draft, setDraft, options, state } = useNavigationEditorState(props);
  const status: UiWorkspaceNavigationStatus | undefined = state.feedback;
  return (
    <section className={SECTION_CLS}>
      <PageHeader variant="section" title={t("navigation")} description={t("navigation-desc")} className="mb-2.5" />
      <Navigation
        pages={options.pages}
        views={options.views}
        value={draft}
        pinnedViews={options.pinned}
        disabled={!state.canEdit}
        dirty={state.dirty}
        saving={state.saving}
        onChange={setDraft}
        onSave={() => {
          void state.save();
        }}
        onReset={() => {
          setDraft(saved);
          state.clearFeedback();
        }}
        {...(status ? { status } : {})}
      />
    </section>
  );
}

export function WorkspaceNavigationSection({
  context,
  info,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly info: NavigationInfo | null;
  readonly onSaved: () => void;
}): ReactElement {
  if (!info) return <NavigationUnavailable context={context} />;
  return <NavigationEditor context={context} info={info} onSaved={onSaved} />;
}
