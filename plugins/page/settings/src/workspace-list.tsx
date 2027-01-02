import {
  workspaceCreateOperation,
  workspaceDeleteOperation,
  workspaceOpenOperation,
} from "@madarch/contract-workspace-state";
import { useState, type ReactElement } from "react";
import {
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiFormProps,
  type UiInputProps,
  type UiPageHeaderProps,
} from "@madarch/contract-ui";
import { SUBSECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";
import type { WorkspaceInfo } from "./model.ts";

interface ListProps {
  readonly context: UiComponentContext;
  readonly workspaces: readonly WorkspaceInfo[];
  readonly activeWorkspaceId: string | null;
  readonly onSaved: () => void;
}

interface DeleteDialogProps {
  readonly context: UiComponentContext;
  readonly target: WorkspaceInfo | null;
  readonly busy: boolean;
  readonly error: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

interface CreateFormProps {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onError: (message: string) => void;
  readonly onCreated: () => void;
}

const hasOp = (context: UiComponentContext, name: string) => context.operations.some((op) => op.name === name);

function DeleteDialogFooter(p: Pick<DeleteDialogProps, "context" | "busy" | "onCancel" | "onConfirm">): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const label = p.busy ? t("workspace-delete-busy") : t("workspace-delete-confirm");
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 pt-4">
      <Button type="button" variant="outline" size="sm" disabled={p.busy} onClick={p.onCancel}>
        {t("cancel")}
      </Button>
      <Button
        type="button"
        variant="default"
        size="sm"
        className="!border-transparent !bg-[var(--facet-risk)] !text-page hover:opacity-90"
        disabled={p.busy}
        data-testid="workspace-delete-confirm"
        onClick={p.onConfirm}
      >
        {label}
      </Button>
    </div>
  );
}

function DeleteWorkspaceDialog(p: DeleteDialogProps): ReactElement | null {
  if (!p.target) return null;
  const Dialog = p.context.component<UiDialogProps>("ui.dialog");
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  return (
    <Dialog
      open
      title={t("workspace-delete-title", { name: p.target.name })}
      closeLabel={t("cancel")}
      onOpenChange={(o) => {
        if (!o && !p.busy) p.onCancel();
      }}
    >
      <p className="m-0 text-small text-ink [overflow-wrap:anywhere]">{t("workspace-delete-warning")}</p>
      <div className="my-3 border-t border-[var(--border-subtle)]" />
      <p className="m-0 text-small text-secondary [overflow-wrap:anywhere]">{t("workspace-delete-last-note")}</p>
      {p.error ? (
        <Alert variant="problem" className="mt-3">
          {p.error}
        </Alert>
      ) : null}
      <DeleteDialogFooter context={p.context} busy={p.busy} onCancel={p.onCancel} onConfirm={p.onConfirm} />
    </Dialog>
  );
}

function useCreateWorkspace(p: CreateFormProps) {
  const [name, setName] = useState("");
  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      p.onError(t("workspace-name-required"));
      return;
    }
    p.onError("");
    p.onBusyChange(true);
    const { context } = p;
    const committed = await workspaceCreateOperation
      .call({ invoke: (name, input) => context.invoke(name, input, context.signal) }, { name: trimmed })
      .catch(() => false);
    p.onBusyChange(false);
    if (!committed) {
      p.onError(t("workspace-create-failed"));
      return;
    }
    setName("");
    p.onCreated();
  };
  return { name, setName, submit };
}

function CreateWorkspaceForm(p: CreateFormProps): ReactElement {
  const Form = p.context.component<UiFormProps>("ui.form");
  const Input = p.context.component<UiInputProps>("ui.input");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const state = useCreateWorkspace(p);
  return (
    <Form
      className="mt-3 flex flex-nowrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void state.submit();
      }}
    >
      <Input
        value={state.name}
        disabled={p.busy}
        aria-label={t("workspace-create-title")}
        placeholder={t("workspace-create-placeholder")}
        data-testid="workspace-create-input"
        className="min-w-0 flex-1"
        onChange={(e) => {
          state.setName(e.target.value);
        }}
      />
      <Button
        type="submit"
        variant="outline"
        size="sm"
        className="shrink-0"
        disabled={p.busy || !state.name.trim()}
        data-testid="workspace-create-submit"
      >
        {t("workspace-create-submit")}
      </Button>
    </Form>
  );
}

async function runOpWrite(
  p: ListProps,
  op: typeof workspaceOpenOperation | typeof workspaceDeleteOperation,
  workspaceId: string,
  setBusy: (b: boolean) => void,
): Promise<boolean> {
  setBusy(true);
  const { context } = p;
  const committed = await op
    .call({ invoke: (name, input) => context.invoke(name, input, context.signal) }, { workspaceId })
    .catch(() => false);
  setBusy(false);
  return committed;
}

function useWorkspaceActions(p: ListProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceInfo | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const refresh = (reload: boolean) => {
    if (reload && p.context.reload) p.context.reload();
    else p.onSaved();
  };
  const runSwitch = async (id: string) => {
    setError("");
    if (await runOpWrite(p, workspaceOpenOperation, id, setBusy)) refresh(true);
    else setError(t("workspace-switch-failed"));
  };
  const runDelete = async () => {
    if (!deleteTarget) return;
    const reload = deleteTarget.id === p.activeWorkspaceId || p.workspaces.length <= 1;
    setDeleteError("");
    setError("");
    if (await runOpWrite(p, workspaceDeleteOperation, deleteTarget.id, setBusy)) {
      setDeleteTarget(null);
      refresh(reload);
    } else setDeleteError(t("workspace-delete-failed"));
  };
  return {
    busy,
    setBusy,
    error,
    setError,
    deleteTarget,
    setDeleteTarget,
    deleteError,
    setDeleteError,
    refresh,
    runSwitch,
    runDelete,
  };
}

type Actions = ReturnType<typeof useWorkspaceActions>;

function WorkspaceRowItem({
  p,
  a,
  ws,
  canOpen,
}: {
  readonly p: ListProps;
  readonly a: Actions;
  readonly ws: WorkspaceInfo;
  readonly canOpen: boolean;
}): ReactElement {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const isActive = ws.id === p.activeWorkspaceId;
  return (
    <li
      className="flex flex-nowrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] py-3"
      data-testid={`workspace-row-${ws.id}`}
    >
      <span className="min-w-0 truncate text-body font-medium text-ink">{ws.name}</span>
      {isActive ? (
        <Badge variant="arch">{t("workspace-active")}</Badge>
      ) : canOpen ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={a.busy}
          data-testid={`workspace-switch-${ws.id}`}
          onClick={() => {
            void a.runSwitch(ws.id);
          }}
        >
          {t("workspace-switch")}
        </Button>
      ) : null}
    </li>
  );
}

function WorkspaceRowsList({ p, a }: { readonly p: ListProps; readonly a: Actions }): ReactElement {
  if (p.workspaces.length === 0) return <p className="m-0 text-small text-muted">{t("workspaces-empty")}</p>;
  const canOpen = hasOp(p.context, workspaceOpenOperation.name);
  return (
    <ul className="m-0 max-h-[320px] list-none overflow-y-auto p-0">
      {p.workspaces.map((ws) => (
        <WorkspaceRowItem key={ws.id} p={p} a={a} ws={ws} canOpen={canOpen} />
      ))}
    </ul>
  );
}

function DangerZoneSection({ p, a }: { readonly p: ListProps; readonly a: Actions }): ReactElement | null {
  if (!hasOp(p.context, workspaceDeleteOperation.name)) return null;
  const active = p.workspaces.find((ws) => ws.id === p.activeWorkspaceId) ?? p.workspaces[0] ?? null;
  if (!active) return null;
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <section className="mt-6 border-t border-[var(--facet-risk-line)] pt-5" data-testid="workspace-danger-zone">
      <div className="flex flex-col items-start gap-3 min-[901px]:flex-row min-[901px]:items-center min-[901px]:justify-between">
        <div className="min-w-0">
          <h3 className="m-0 text-body font-semibold text-ink">{t("workspace-danger-title")}</h3>
          <p className="m-0 mt-1 text-small text-secondary">{t("workspace-danger-desc")}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 !border-[var(--facet-risk-line)] !text-[var(--facet-risk)] hover:!bg-[var(--facet-risk-soft)]"
          disabled={a.busy}
          data-testid="workspace-danger-delete"
          onClick={() => {
            a.setDeleteError("");
            a.setDeleteTarget(active);
          }}
        >
          {t("workspace-danger-button")}
        </Button>
      </div>
    </section>
  );
}

export function WorkspaceListSection(p: ListProps): ReactElement {
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const a = useWorkspaceActions(p);
  const closeDialog = () => {
    a.setDeleteTarget(null);
    a.setDeleteError("");
  };
  return (
    <>
      <section className={SUBSECTION_CLS} data-testid="workspaces-management">
        <PageHeader variant="section" title={t("workspaces-title")} />
        {a.error ? <Alert variant="problem">{a.error}</Alert> : null}
        <WorkspaceRowsList p={p} a={a} />
        {hasOp(p.context, workspaceCreateOperation.name) ? (
          <CreateWorkspaceForm
            context={p.context}
            busy={a.busy}
            onBusyChange={a.setBusy}
            onError={a.setError}
            onCreated={() => {
              a.refresh(true);
            }}
          />
        ) : null}
      </section>
      <DangerZoneSection p={p} a={a} />
      <DeleteWorkspaceDialog
        context={p.context}
        target={a.deleteTarget}
        busy={a.busy}
        error={a.deleteError}
        onCancel={closeDialog}
        onConfirm={() => {
          void a.runDelete();
        }}
      />
    </>
  );
}
