import { useState, type ReactElement } from "react";
import {
  invokeFormWrite,
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiComponentType,
  type UiDialogProps,
  type UiFieldLabelProps,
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
  readonly isActive: boolean;
  readonly isLast: boolean;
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

interface RowProps {
  readonly context: UiComponentContext;
  readonly workspace: WorkspaceInfo;
  readonly isActive: boolean;
  readonly canOpen: boolean;
  readonly canRename: boolean;
  readonly canDelete: boolean;
  readonly busy: boolean;
  readonly editing: boolean;
  readonly draftName: string;
  readonly onDraftChange: (value: string) => void;
  readonly onStartRename: () => void;
  readonly onCancelRename: () => void;
  readonly onSaveRename: () => void;
  readonly onSwitch: () => void;
  readonly onRequestDelete: () => void;
}

const hasOp = (context: UiComponentContext, name: string) => context.operations.some((op) => op.name === name);

function DeleteDialogNotice({
  Alert,
  isActive,
  isLast,
}: {
  readonly Alert: UiComponentType<UiAlertProps>;
  readonly isActive: boolean;
  readonly isLast: boolean;
}): ReactElement | null {
  if (isLast) return <Alert variant="warning">{t("workspace-delete-last-note")}</Alert>;
  if (isActive) return <Alert variant="warning">{t("workspace-delete-active-note")}</Alert>;
  return null;
}

function DeleteWorkspaceDialog(p: DeleteDialogProps): ReactElement | null {
  if (!p.target) return null;
  const Dialog = p.context.component<UiDialogProps>("ui.dialog");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const label = p.busy ? t("workspace-delete-busy") : t("workspace-delete-confirm");
  return (
    <Dialog
      open
      title={t("workspace-delete-title")}
      closeLabel={t("cancel")}
      onOpenChange={(o) => {
        if (!o && !p.busy) p.onCancel();
      }}
    >
      <p className="m-0 text-small text-ink [overflow-wrap:anywhere]">
        {t("workspace-delete-warning", { name: p.target.name })}
      </p>
      <DeleteDialogNotice Alert={Alert} isActive={p.isActive} isLast={p.isLast} />
      {p.error ? <Alert variant="problem">{p.error}</Alert> : null}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
        <Button type="button" variant="ghost" size="sm" disabled={p.busy} onClick={p.onCancel}>
          {t("cancel")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-danger"
          disabled={p.busy}
          data-testid="workspace-delete-confirm"
          onClick={p.onConfirm}
        >
          {label}
        </Button>
      </div>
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
    const outcome = await invokeFormWrite(() =>
      p.context.invoke("workspace.create", { name: trimmed }, p.context.signal),
    );
    p.onBusyChange(false);
    if (outcome !== "committed") {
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
  const Label = p.context.component<UiFieldLabelProps>("ui.field-label");
  const Input = p.context.component<UiInputProps>("ui.input");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const state = useCreateWorkspace(p);
  return (
    <Form
      className="mt-4 flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-4 sm:flex-row sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        void state.submit();
      }}
    >
      <div className="min-w-0 flex-1">
        <Label stacked small>
          {t("workspace-create-title")}
          <Input
            value={state.name}
            disabled={p.busy}
            placeholder={t("workspace-create-placeholder")}
            data-testid="workspace-create-input"
            onChange={(e) => {
              state.setName(e.target.value);
            }}
          />
        </Label>
      </div>
      <Button type="submit" size="sm" disabled={p.busy || !state.name.trim()} data-testid="workspace-create-submit">
        {t("workspace-create-submit")}
      </Button>
    </Form>
  );
}

function WorkspaceRowActions(p: RowProps): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const { id } = p.workspace;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
      {!p.isActive && p.canOpen ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={p.busy}
          data-testid={`workspace-switch-${id}`}
          onClick={p.onSwitch}
        >
          {t("workspace-switch")}
        </Button>
      ) : null}
      {p.canRename ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={p.busy}
          data-testid={`workspace-rename-${id}`}
          onClick={p.onStartRename}
        >
          {t("workspace-rename")}
        </Button>
      ) : null}
      {p.canDelete ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={p.busy}
          className="text-danger"
          data-testid={`workspace-delete-${id}`}
          onClick={p.onRequestDelete}
        >
          {t("workspace-delete")}
        </Button>
      ) : null}
    </div>
  );
}

function WorkspaceEditRow(p: RowProps): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Form = p.context.component<UiFormProps>("ui.form");
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <li className="border-b border-[var(--border-subtle)] py-3" data-testid={`workspace-row-${p.workspace.id}`}>
      <Form
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        onSubmit={(e) => {
          e.preventDefault();
          p.onSaveRename();
        }}
      >
        <Input
          value={p.draftName}
          disabled={p.busy}
          aria-label={t("name")}
          data-testid={`workspace-rename-input-${p.workspace.id}`}
          className="min-w-0 flex-1"
          onChange={(e) => {
            p.onDraftChange(e.target.value);
          }}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="submit" size="sm" disabled={p.busy || !p.draftName.trim()}>
            {t("workspace-rename-save")}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={p.busy} onClick={p.onCancelRename}>
            {t("cancel")}
          </Button>
        </div>
      </Form>
    </li>
  );
}

function WorkspaceRow(p: RowProps): ReactElement {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  if (p.editing) return <WorkspaceEditRow {...p} />;
  return (
    <li
      className="flex flex-col gap-2 border-b border-[var(--border-subtle)] py-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid={`workspace-row-${p.workspace.id}`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-body font-medium text-ink [overflow-wrap:anywhere]">{p.workspace.name}</span>
          {p.isActive ? <Badge variant="neutral">{t("workspace-active")}</Badge> : null}
        </div>
        <div className="text-small text-muted [overflow-wrap:anywhere]">{p.workspace.id}</div>
      </div>
      <WorkspaceRowActions {...p} />
    </li>
  );
}

function useWorkspaceActions(p: ListProps) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceInfo | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const refresh = (reload: boolean) => {
    if (reload && p.context.reload) p.context.reload();
    else p.onSaved();
  };
  const runSwitch = async (workspaceId: string) => {
    setError("");
    setStatus("");
    setBusy(true);
    const out = await invokeFormWrite(() => p.context.invoke("workspace.open", { workspaceId }, p.context.signal));
    setBusy(false);
    if (out !== "committed") {
      setError(t("workspace-switch-failed"));
      return;
    }
    refresh(true);
  };
  const runRename = async (ws: WorkspaceInfo) => {
    const trimmed = draftName.trim();
    if (!trimmed) {
      setError(t("workspace-name-required"));
      return;
    }
    setError("");
    setStatus("");
    setBusy(true);
    const out = await invokeFormWrite(() =>
      p.context.invoke("workspace.rename", { workspaceId: ws.id, name: trimmed }, p.context.signal),
    );
    setBusy(false);
    if (out !== "committed") {
      setError(t("workspace-name-save-failed"));
      return;
    }
    setEditingId(null);
    setStatus(t("workspace-name-saved"));
    refresh(ws.id === p.activeWorkspaceId);
  };
  const runDelete = async () => {
    if (!deleteTarget) return;
    const reload = deleteTarget.id === p.activeWorkspaceId || p.workspaces.length <= 1;
    setDeleteError("");
    setError("");
    setStatus("");
    setBusy(true);
    const out = await invokeFormWrite(() =>
      p.context.invoke("workspace.delete", { workspaceId: deleteTarget.id }, p.context.signal),
    );
    setBusy(false);
    if (out !== "committed") {
      setDeleteError(t("workspace-delete-failed"));
      return;
    }
    setDeleteTarget(null);
    refresh(reload);
  };
  return {
    busy,
    setBusy,
    status,
    setStatus,
    error,
    setError,
    editingId,
    setEditingId,
    draftName,
    setDraftName,
    deleteTarget,
    setDeleteTarget,
    deleteError,
    setDeleteError,
    refresh,
    runSwitch,
    runRename,
    runDelete,
  };
}

function WorkspaceRowsList({
  p,
  a,
}: {
  readonly p: ListProps;
  readonly a: ReturnType<typeof useWorkspaceActions>;
}): ReactElement {
  if (p.workspaces.length === 0) return <p className="m-0 text-small text-muted">{t("workspaces-empty")}</p>;
  const perms = {
    canOpen: hasOp(p.context, "workspace.open"),
    canRename: hasOp(p.context, "workspace.rename"),
    canDelete: hasOp(p.context, "workspace.delete"),
  };
  return (
    <ul className="m-0 list-none p-0">
      {p.workspaces.map((ws) => (
        <WorkspaceRow
          key={ws.id}
          context={p.context}
          workspace={ws}
          isActive={ws.id === p.activeWorkspaceId}
          {...perms}
          busy={a.busy}
          editing={a.editingId === ws.id}
          draftName={a.editingId === ws.id ? a.draftName : ws.name}
          onDraftChange={a.setDraftName}
          onStartRename={() => {
            a.setError("");
            a.setStatus("");
            a.setEditingId(ws.id);
            a.setDraftName(ws.name);
          }}
          onCancelRename={() => {
            a.setEditingId(null);
            a.setDraftName("");
          }}
          onSaveRename={() => {
            void a.runRename(ws);
          }}
          onSwitch={() => {
            void a.runSwitch(ws.id);
          }}
          onRequestDelete={() => {
            a.setDeleteError("");
            a.setDeleteTarget(ws);
          }}
        />
      ))}
    </ul>
  );
}

export function WorkspaceListSection(p: ListProps): ReactElement {
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const a = useWorkspaceActions(p);
  return (
    <section className={SUBSECTION_CLS} data-testid="workspaces-management">
      <PageHeader variant="section" title={t("workspaces-title")} description={t("workspaces-desc")} />
      {a.error ? <Alert variant="problem">{a.error}</Alert> : null}
      {a.status ? (
        <p role="status" className="m-0 text-small text-secondary">
          {a.status}
        </p>
      ) : null}
      <WorkspaceRowsList p={p} a={a} />
      {hasOp(p.context, "workspace.create") ? (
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
      <DeleteWorkspaceDialog
        context={p.context}
        target={a.deleteTarget}
        isActive={Boolean(a.deleteTarget && a.deleteTarget.id === p.activeWorkspaceId)}
        isLast={p.workspaces.length <= 1}
        busy={a.busy}
        error={a.deleteError}
        onCancel={() => {
          a.setDeleteTarget(null);
          a.setDeleteError("");
        }}
        onConfirm={() => {
          void a.runDelete();
        }}
      />
    </section>
  );
}
