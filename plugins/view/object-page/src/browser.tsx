import { collectLinkableTexts, renderLinkedText, useInlineLinks } from "./inline-links.tsx";
import { useObjectTabs } from "./object-tabs.ts";
import { type BodyProps, readViewMeta } from "./record-view-meta.ts";
import { t } from "./messages.ts";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiAlertProps,
  type UiComponentContext,
  record,
  type UiBadgeVariant,
  type UiTabsProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { ObjectHeader } from "./sections.tsx";
import { renderEmbeddedMode, type EmbeddedObjectProps } from "./embedded.tsx";
import { cardExtensionView, useCardExtensions } from "./object-extensions.tsx";
import { ObjectRecords } from "./object-records.tsx";
import { resolveObject, useLoadedObject, useObjectSchema } from "./use-object.ts";

function usePageTitle(setPageTitle: UiComponentContext["setPageTitle"], operation: string, id: string, title: string) {
  const routeKey = hashHref("collection", operation, id);
  useEffect(() => {
    setPageTitle?.(routeKey, title);
  }, [setPageTitle, routeKey, title]);
}

function headerConfig(context: UiComponentContext) {
  const raw = context.props?.statusField;
  const statusField = typeof raw === "string" ? raw : undefined;
  const statusVariants = record(context.props?.statusVariants) as Readonly<Record<string, UiBadgeVariant>> | undefined;
  return { statusField, statusVariants };
}

function useBodyView(props: BodyProps) {
  const { context, target } = props;
  const { statusField, statusVariants } = headerConfig(context);
  const meta = readViewMeta(target, props.detail, props.loaded, statusField);
  const linkTexts = useMemo(
    () => collectLinkableTexts(props.loaded.entity, meta.skip, meta.leadText),
    [props.loaded.entity, meta.skip, meta.leadText],
  );
  const inlineLinks = useInlineLinks(context, target.id, linkTexts);
  usePageTitle(context.setPageTitle, target.operation, target.id, meta.title);
  return { meta, statusVariants, inlineLinks };
}

function headerBadgeProps(
  meta: ReturnType<typeof readViewMeta>,
  statusVariants?: Readonly<Record<string, UiBadgeVariant>>,
) {
  return {
    ...(meta.status ? { status: meta.status } : {}),
    ...(meta.statusKey ? { statusKey: meta.statusKey } : {}),
    ...(statusVariants ? { statusVariants } : {}),
  };
}

function ObjectBody(props: BodyProps): ReactElement {
  const { context, target } = props;
  const { entries, card } = useCardExtensions(props);
  const { meta, statusVariants, inlineLinks } = useBodyView(props);
  const tabs = useObjectTabs(context, entries);
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const extension = entries.find((e) => e.extension.kind === "tab" && e.extensionId === tabs.tab);
  const lead = !tabs.editing && meta.leadText ? renderLinkedText(meta.leadText, inlineLinks) : undefined;
  const extensionActions = entries
    .filter((e) => e.extension.kind === "action")
    .map((e) => cardExtensionView(context, card, e));
  return (
    <div className="ui-object-page flex min-w-0 flex-col gap-3">
      <ObjectHeader
        context={context}
        operation={target.operation}
        label={target.metadata.label}
        title={meta.title}
        {...(lead ? { lead } : {})}
        {...headerBadgeProps(meta, statusVariants)}
        canEdit={Boolean(target.canUpdate && props.schema)}
        editing={tabs.editing}
        extensionActions={extensionActions}
        onToggleEdit={tabs.onToggleEdit}
      >
        <Tabs label={target.metadata.label} items={tabs.items} activeId={tabs.tab} onSelect={tabs.setTab} />
      </ObjectHeader>
      {extension
        ? cardExtensionView(context, card, extension)
        : renderRecords({ ...props, ...tabs, meta, entries, card, inlineLinks })}
    </div>
  );
}

function renderRecords(props: Parameters<typeof ObjectRecords>[0]) {
  const { context, target } = props;
  return props.tab === "about" ? (
    <ObjectType context={context} operation={target.operation} label={target.metadata.label} />
  ) : (
    <ObjectRecords {...props} />
  );
}

function StandaloneObjectPage({ context }: { readonly context: UiComponentContext }): ReactElement {
  const target = useMemo(() => resolveObject(context), [context]);
  const [reloadTick, setReloadTick] = useState(0);
  const { detail, loaded, error } = useLoadedObject(context, target, reloadTick);
  const schema = useObjectSchema(context, target);
  const onChanged = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  if (error) {
    const Alert = context.component<UiAlertProps>("ui.alert");
    return <Alert variant="problem">{error}</Alert>;
  }
  if (!target || !detail || !loaded) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  return (
    <ObjectBody
      key={`${target.operation}:${target.id}`}
      context={context}
      target={target}
      detail={detail}
      loaded={loaded}
      schema={schema}
      revision={reloadTick}
      onChanged={onChanged}
    />
  );
}

export default function ObjectPageView({ context, props }: UiReactComponentProps<EmbeddedObjectProps>): ReactElement {
  return renderEmbeddedMode(context, props) ?? <StandaloneObjectPage context={context} />;
}

function ObjectType({
  context,
  operation,
  label,
}: {
  context: UiComponentContext;
  operation: string;
  label: string;
}): ReactElement {
  const description = context.operations.find(({ name }) => name === operation)?.description;
  return (
    <section>
      {description && <p>{description}</p>}
      <a href={hashHref("collection", operation) + "?tab=about"}>{label}</a>
    </section>
  );
}
