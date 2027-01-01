import { useState, type ReactNode, type ReactElement } from "react";
import {
  catalogTypeLocation,
  resolveObjectBinding,
  supportsCollectionAction,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDialogProps,
  type UiEntityWorkspaceProps,
  type UiIconProps,
  type UiObjectBinding,
  type UiObjectModel,
} from "@madarch/contract-ui";
import { ObjectEditPanel, type ObjectEditActions } from "./edit-actions.tsx";
import { usePendingWriteStore } from "./pending-write.ts";
import { CreateRecordForm, type PendingCreateStore } from "./list-create.tsx";
import { t } from "./messages.ts";

export interface ListTitleProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions | undefined;
  readonly sourceOperation?: string | undefined;
  readonly lead?: ReactNode | undefined;
}

type CatalogLocation = ReturnType<typeof catalogTypeLocation>;

function createBinding(context: UiComponentContext, kind: string | undefined) {
  const binding = kind && resolveObjectBinding(context.operations, kind);
  if (!binding) return undefined;
  const operation = binding.detail.operation.replace(/\.get$/, ".create");
  if (operation === binding.detail.operation) return undefined;
  return supportsCollectionAction(
    context.operations,
    binding.listOperation,
    binding.owner,
    binding.collection.actions,
    "create",
  )
    ? { binding, operation }
    : undefined;
}

function sourceDetails({ context, actions, sourceOperation }: ListTitleProps) {
  const operation = sourceOperation ?? actions?.loaded.sourceOperation;
  const source = context.operations.find((op) => op.name === operation && op.collection);
  const catalog = source ? catalogTypeLocation(context.pages, source.name) : undefined;
  return {
    catalog,
    create: createBinding(context, source?.entityKind),
  };
}

function ListSettingsDialog({
  context,
  actions,
  title,
  close,
}: Pick<ListTitleProps, "context" | "actions"> & {
  readonly title: string;
  readonly close: () => void;
}) {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  return (
    <Dialog
      open
      title={`${t("about-view")} · ${title}`}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {actions?.editing ? <ObjectEditPanel context={context} actions={actions} /> : null}
    </Dialog>
  );
}

function CreateDialog({
  context,
  create,
  close,
  onChanged,
  pendingCreates,
}: {
  readonly context: UiComponentContext;
  readonly create: NonNullable<ReturnType<typeof createBinding>>;
  readonly close: () => void;
  readonly onChanged: (() => void) | undefined;
  readonly pendingCreates: PendingCreateStore;
}) {
  const Dialog = context.component<UiDialogProps>("ui.dialog");
  return (
    <Dialog
      open
      title={t("create")}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <CreateRecordForm
        context={context}
        {...create}
        pendingCreates={pendingCreates}
        onCancel={close}
        onSaved={() => {
          close();
          onChanged?.();
        }}
      />
    </Dialog>
  );
}

function listTabItems(catalog: CatalogLocation) {
  return [
    { id: "records", label: t("records") },
    ...(catalog ? [{ id: "type", label: t("about-type"), href: catalog.typeHref }] : []),
  ];
}

interface ListWorkspaceProps extends ListTitleProps {
  readonly total?: number | undefined;
  readonly viewTitle?: string | undefined;
  readonly renderBody?: (createAction?: ReactNode, onAbout?: () => void, emptyCreateAction?: ReactNode) => ReactNode;
  readonly onCreated?: () => void;
}

function listBadge(context: UiComponentContext, total: number | undefined): ReactElement | undefined {
  if (total === undefined) return undefined;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant="neutral">{String(total)}</Badge>;
}

function CreateAction({
  context,
  open,
  label,
}: {
  readonly context: UiComponentContext;
  readonly open: () => void;
  readonly label?: string;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button type="button" size="sm" className="!gap-1 !border-0 !font-medium" onClick={open}>
      <Icon name="plus" size={12} className="stroke-[2.2]" />
      {label ?? t("create")}
    </Button>
  );
}

function useListAbout(actions: ObjectEditActions | undefined) {
  const [showAbout, setShowAbout] = useState(false);
  const open = () => {
    setShowAbout(true);
    if (actions?.canEdit && !actions.editing) actions.onToggleEdit();
  };
  const close = () => {
    setShowAbout(false);
    actions?.onCloseEdit();
  };
  return { showAbout, open, close };
}

function WorkspaceView({
  context,
  model,
  total,
  catalog,
  lead,
  body,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly total: number | undefined;
  readonly catalog: CatalogLocation;
  readonly lead?: ReactNode | undefined;
  readonly body: ReactNode;
}): ReactElement {
  const EntityWorkspace = context.component<UiEntityWorkspaceProps>("ui.entity-workspace");
  return (
    <EntityWorkspace
      title={model.title}
      badge={listBadge(context, total)}
      tabs={listTabItems(catalog)}
      activeTab="records"
      tabsLabel={model.title}
      {...(lead !== undefined ? { lead } : {})}
      records={body}
    />
  );
}

export function ListTitleRegion(p: ListWorkspaceProps): ReactElement {
  const { context, model, actions } = p;
  const [creating, setCreating] = useState(false);
  const pendingCreates: PendingCreateStore = usePendingWriteStore();
  const { create, catalog } = sourceDetails(p);
  const about = useListAbout(actions);
  const openCreate = () => {
    setCreating(true);
  };
  const closeCreate = () => {
    setCreating(false);
  };
  const createAction = create ? <CreateAction context={context} open={openCreate} /> : undefined;
  const emptyCreateAction = create ? (
    <CreateAction context={context} open={openCreate} label={t("create-record")} />
  ) : undefined;
  const createDialogProps = { context, close: closeCreate, onChanged: p.onCreated, pendingCreates };
  const body = p.renderBody?.(createAction, about.open, emptyCreateAction);
  return (
    <>
      <WorkspaceView context={context} model={model} total={p.total} catalog={catalog} lead={p.lead} body={body} />
      {about.showAbout ? (
        <ListSettingsDialog
          context={context}
          title={p.viewTitle ?? model.title}
          close={about.close}
          actions={actions}
        />
      ) : null}
      {create && creating ? <CreateDialog key={create.operation} create={create} {...createDialogProps} /> : null}
    </>
  );
}
