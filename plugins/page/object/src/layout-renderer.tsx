import { Component, useState, type ReactElement, type ReactNode } from "react";
import {
  validateLayout,
  type LayoutAvailable,
  type LayoutNode,
  type UiAlertProps,
  type UiComponentContext,
  type UiEntityPageProps,
  type UiLayout,
  type UiObjectBinding,
  type UiObjectCardContext,
  type UiObjectModel,
} from "@madarch/contract-ui";
import type { UiRoleDefinition } from "@madarch/contract-ui";
import type { ObjectEditActions } from "./edit-actions.tsx";
import { ListTitleRegion, type ListTitleProps } from "./list-title.tsx";
import { FragmentInspector, type FragmentAddress } from "./fragment-inspector.tsx";
import { fieldLabel, t } from "./messages.ts";
import { BodyRegion, FormatValue, PropertiesRegion, RelationsRegion, TitleRegion } from "./regions.tsx";
import { ObjectRelationsDiagram } from "./around.tsx";
import { wrapRoleRegion } from "./role-regions.tsx";

interface BoundaryProps {
  readonly resetKey: string;
  readonly onError: (error: Error) => void;
  readonly fallback: ReactNode;
  readonly children: ReactNode;
}
interface BoundaryState {
  readonly failedKey?: string;
}

export class LayoutErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = {};

  static getDerivedStateFromError(): BoundaryState {
    return { failedKey: "__failed__" };
  }

  override componentDidCatch(error: Error): void {
    this.setState({ failedKey: this.props.resetKey });
    this.props.onError(error);
  }

  override render(): ReactNode {
    if (this.state.failedKey === this.props.resetKey || this.state.failedKey === "__failed__") {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

interface LayoutSharedProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly actions?: ObjectEditActions;
  readonly role?: UiRoleDefinition | undefined;
  readonly card?: UiObjectCardContext | undefined;
  readonly showBlockExtensions?: boolean | undefined;
}

function useFragment(model: UiObjectModel) {
  const [selection, setSelection] = useState<{ owner: string; address: FragmentAddress }>();
  const owner = JSON.stringify(model.ref);
  const onFragment = (address: FragmentAddress) => {
    setSelection({ owner, address });
  };
  return {
    address: selection?.owner === owner ? selection.address : undefined,
    clear: () => {
      setSelection(undefined);
    },
    body: { onFragment, selectedFragment: selection?.owner === owner ? selection.address : undefined },
  };
}

function BaseBlockExtensions({
  context,
  model,
  card,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly card: UiObjectCardContext;
}): ReactElement | null {
  if (!context.renderObjectExtension) return null;
  const opNames = new Set(context.operations.map((o) => o.name));
  const blocks = (context.objectExtensions ?? [])
    .filter((entry) => {
      const ext = entry.extension;
      if (ext.kind !== "block" || ext.entityKind !== model.ref.entityKind) return false;
      if (!ext.requiresAll.every((req) => opNames.has(req))) return false;
      return !context.hasReactComponent || context.hasReactComponent(ext.node.componentId);
    })
    .sort((a, b) => (a.extension.order ?? 0) - (b.extension.order ?? 0));
  if (!blocks.length) return null;
  return (
    <>
      {blocks.map((entry) => {
        const key = `${model.ref.entityKind}:${model.ref.id}:${entry.extensionId}`;
        return (
          <LayoutErrorBoundary key={entry.extensionId} resetKey={key} onError={() => {}} fallback={null}>
            <div data-extension-id={entry.extensionId}>
              {context.renderObjectExtension?.(entry.extension.node, card, entry.extension.node.instanceId)}
            </div>
          </LayoutErrorBoundary>
        );
      })}
    </>
  );
}

function BaseDocumentContent(p: LayoutSharedProps & { readonly body: ReactElement }): ReactElement {
  const { context, model, card, showBlockExtensions, body } = p;
  const blocks =
    showBlockExtensions && card ? <BaseBlockExtensions context={context} model={model} card={card} /> : null;
  return (
    <>
      {blocks}
      {body}
    </>
  );
}

function renderBaseRelations(p: LayoutSharedProps, fragment: ReturnType<typeof useFragment>): ReactElement {
  const extra = p.actions ? { actions: p.actions } : {};
  if (!fragment.address) return <RelationsRegion context={p.context} model={p.model} {...extra} />;
  return (
    <FragmentInspector
      context={p.context}
      model={p.model}
      address={fragment.address}
      onBack={fragment.clear}
      onChanged={p.actions?.onChanged}
    />
  );
}

export function BaseLayoutView(p: LayoutSharedProps): ReactElement {
  const { context, model, binding, actions, role } = p;
  const fragment = useFragment(model);
  const extra = actions ? { actions } : {};
  const body = <BodyRegion context={context} model={model} binding={binding} {...fragment.body} />;
  const document = wrapRoleRegion(context, role, "body", t("body"), <BaseDocumentContent {...p} body={body} />);
  const properties = <PropertiesRegion context={context} model={model} binding={binding} hasEntityHeader {...extra} />;
  const relations = renderBaseRelations(p, fragment);
  const EntityPage = context.component<UiEntityPageProps>("ui.entity-page");
  return (
    <div
      className="ui-object-page flex min-w-0 flex-col gap-4"
      data-layout-mode="base"
      data-entity-kind={model.ref.entityKind}
      data-evidence-open={fragment.address ? "1" : undefined}
    >
      <EntityPage
        asideDisclosure={{
          label: `${t("relations")} (${String(model.relations.length)})`,
          returnLabel: t("return-to-reading"),
          renderHeader: (trailing) => (
            <TitleRegion context={context} model={model} binding={binding} trailing={trailing} {...extra} />
          ),
        }}
        document={
          <>
            {document}
            {properties}
            <ObjectRelationsDiagram context={context} model={model} />
          </>
        }
        relations={relations}
        asideJumpLabel={`${t("jump-to-relations")} (${String(model.relations.length)})`}
      />
    </div>
  );
}

function collectHoistedFields(node: LayoutNode, out: Set<string>): void {
  if (node.kind === "field") out.add(node.field);
  else if (node.kind === "group") {
    for (const child of node.children) collectHoistedFields(child, out);
  }
}

interface CustomNodeProps extends LayoutSharedProps {
  readonly node: LayoutNode;
  readonly list: boolean;
  readonly listTitle: ListTitleProps | undefined;
  readonly hoistedFields: ReadonlySet<string>;
  readonly card: UiObjectCardContext;
  readonly onFallback: (reason: string) => void;
}

function renderExtensionNode(p: CustomNodeProps & { readonly extensionId: string }): ReactElement {
  const entry = p.context.objectExtensions?.find((e) => e.extensionId === p.extensionId);
  const compId = entry?.extension.node.componentId;
  if (!entry || !compId || !p.context.renderObjectExtension) {
    p.onFallback(`unavailable-extension:${p.extensionId}`);
    return <div data-instance-id={p.node.instanceId} />;
  }
  if (p.context.hasReactComponent && !p.context.hasReactComponent(compId)) {
    p.onFallback(`disabled-component:${compId}`);
    return <div data-instance-id={p.node.instanceId} />;
  }
  return (
    <div data-instance-id={p.node.instanceId} data-extension-id={p.extensionId}>
      {p.context.renderObjectExtension(entry.extension.node, p.card, p.node.instanceId)}
    </div>
  );
}

const REGION_LABELS = {
  properties: "properties",
  body: "body",
  relations: "relations",
} as const;

function renderRegionBody(p: CustomNodeProps, region: keyof typeof REGION_LABELS): ReactElement {
  const { context, model, binding, hoistedFields, actions, listTitle } = p;
  const extra = actions ? { actions } : {};
  if (region === "properties")
    return (
      <PropertiesRegion
        context={context}
        model={model}
        binding={binding}
        excludedFields={hoistedFields}
        hasEntityHeader={!p.list}
        {...extra}
      />
    );
  if (region === "body") return <BodyRegion context={context} model={model} binding={binding} listTitle={listTitle} />;
  return <RelationsRegion context={context} model={model} showDiagramJump={!p.list} {...extra} />;
}

function renderRegionNode(
  p: CustomNodeProps & { readonly region: "title" | "properties" | "body" | "relations" },
): ReactElement {
  const { context, model, binding, actions, region } = p;
  const extra = actions ? { actions } : {};
  if (region === "title") {
    if (p.listTitle) return <></>;
    const Title = p.list ? ListTitleRegion : TitleRegion;
    return <Title context={context} model={model} binding={binding} {...extra} />;
  }
  return wrapRoleRegion(context, p.role, region, t(REGION_LABELS[region]), renderRegionBody(p, region));
}

function renderFieldNode(p: CustomNodeProps & { readonly field: string; readonly format: string }): ReactElement {
  const value = p.model.properties[p.field];
  if (value === undefined) return <div data-instance-id={p.node.instanceId} />;
  const columnLabel = (key: string) => fieldLabel(key, p.binding.owner, p.binding.collection.locales);
  return (
    <div data-instance-id={p.node.instanceId} data-field={p.field}>
      <FormatValue
        context={p.context}
        object={p.model}
        format={p.format}
        value={value}
        title={columnLabel(p.field)}
        columnLabel={columnLabel}
        strict
        onMissingComponent={p.onFallback}
      />
    </div>
  );
}

function CustomNodeView(p: CustomNodeProps): ReactElement {
  const { node } = p;
  if (node.kind === "region") return renderRegionNode({ ...p, region: node.region });
  if (node.kind === "field") return renderFieldNode({ ...p, field: node.field, format: node.format });
  if (node.kind === "extension") return renderExtensionNode({ ...p, extensionId: node.extensionId });
  const cls = node.axis === "row" ? "flex min-w-0 flex-row flex-wrap gap-4" : "flex min-w-0 flex-col gap-4";
  return (
    <div className={cls} data-instance-id={node.instanceId}>
      {node.children.map((child) => (
        <CustomNodeView key={child.instanceId} {...p} node={child} />
      ))}
    </div>
  );
}

function layoutFallback(p: LayoutSharedProps): ReactElement {
  const extra = p.actions ? { actions: p.actions } : {};
  return <BaseLayoutView context={p.context} model={p.model} binding={p.binding} role={p.role} {...extra} />;
}

function hoistedFieldSet(layout: UiLayout): Set<string> {
  const hoisted = new Set<string>();
  collectHoistedFields(layout.root, hoisted);
  return hoisted;
}

export function CustomLayoutView(
  p: LayoutSharedProps & {
    readonly layout: UiLayout;
    readonly available: LayoutAvailable;
    readonly card: UiObjectCardContext;
    readonly onFallback: (reason: string) => void;
  },
): ReactElement {
  const extra = p.actions ? { actions: p.actions } : {};
  const checked = validateLayout(p.layout, p.model.schema, p.available);
  if (!checked.ok) return layoutFallback(p);
  const hoistedFields = hoistedFieldSet(checked.layout);
  const list = checked.layout.mode === "list";
  const { context, model, binding } = p;
  const listTitle =
    list && model.body.some((item) => item.kind === "embed" && item.id === "self-embed")
      ? { context, model, binding, ...extra }
      : undefined;
  return (
    <div
      className="ui-object-page flex min-w-0 flex-col gap-4"
      data-layout-mode={checked.layout.mode === "list" ? "list" : "custom"}
      data-entity-kind={p.model.ref.entityKind}
    >
      <CustomNodeView
        node={checked.layout.root}
        list={list}
        listTitle={listTitle}
        {...{ context, model, binding }}
        hoistedFields={hoistedFields}
        card={p.card}
        role={p.role}
        {...extra}
        onFallback={p.onFallback}
      />
      {!list ? <ObjectRelationsDiagram context={context} model={model} /> : null}
    </div>
  );
}

export function PageFallbackAlert({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  return <Alert variant="problem">{t("page-error")}</Alert>;
}
