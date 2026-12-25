import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiDiagramFrameProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiSchemaViewProps,
} from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function SectionTitle({
  context,
  title,
}: {
  readonly context: UiComponentContext;
  readonly title: string | undefined;
}): ReactNode {
  if (!title) return null;
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return <Header variant="section" titleStyle="sans" title={title} className="!mb-0" />;
}

function Section({
  context,
  slot,
  title,
  body,
}: {
  readonly context: UiComponentContext;
  readonly slot: string;
  readonly title: string | undefined;
  readonly body: ReactNode;
}): ReactElement {
  return (
    <section data-slot={slot} className="flex min-w-0 flex-col gap-2">
      <SectionTitle context={context} title={title} />
      {body}
    </section>
  );
}

function SchemaDiagram({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiSchemaViewProps;
}): ReactNode {
  const source = str(raw.diagram);
  if (!source) return null;
  const Frame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
  return (
    <section data-slot="diagram" className="flex min-w-0 flex-col gap-2" data-testid="type-schema-diagram">
      <Frame title={str(raw.diagramTitle) ?? ""} format={str(raw.diagramFormat) ?? "mermaid"} source={source} />
    </section>
  );
}

function EmptyFields({ context, text }: { readonly context: UiComponentContext; readonly text: string }): ReactElement {
  const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
  return <Message kind="empty" text={text} />;
}

function SchemaColumns({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiSchemaViewProps;
}): ReactElement {
  const fields = raw.fields ?? raw.children;
  const empty = str(raw.emptyFields);
  const fieldsBody = fields !== undefined ? fields : empty ? <EmptyFields context={context} text={empty} /> : null;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-5 min-[741px]:grid-cols-2">
      <Section context={context} slot="fields" title={str(raw.fieldsTitle)} body={fieldsBody as ReactNode} />
      <Section context={context} slot="relations" title={str(raw.relationsTitle)} body={raw.relations as ReactNode} />
    </div>
  );
}

export default function SchemaViewPlugin({ context, props }: UiReactComponentProps<UiSchemaViewProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSchemaViewProps;
  return (
    <div
      data-testid={str(raw.testId) ?? "schema-view"}
      className={cn("ui-schema-view flex min-w-0 flex-col gap-4", raw.className)}
    >
      {raw.record !== undefined ? (
        <div data-slot="record" className="min-w-0">
          {raw.record as ReactNode}
        </div>
      ) : null}
      {raw.about !== undefined ? (
        <section data-slot="about" className="flex min-w-0 flex-col gap-2">
          {str(raw.aboutTitle) ? <SectionTitle context={context} title={str(raw.aboutTitle) ?? ""} /> : null}
          {raw.about as ReactNode}
        </section>
      ) : null}
      <SchemaColumns context={context} raw={raw} />
      <SchemaDiagram context={context} raw={raw} />
    </div>
  );
}
