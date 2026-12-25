import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiComponentContext,
  type UiComponentType,
  type UiInlineContentProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiSchemaViewProps,
  type UiTypeDefinitionProps,
  type UiTypographyProps,
} from "@madarch/contract-ui";
import { DefinitionHeader } from "./header.tsx";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function About({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeDefinitionProps;
}): ReactNode {
  if (raw.aboutContent !== undefined) return raw.aboutContent as ReactNode;
  const source = str(raw.about);
  if (!source) return null;
  const Inline =
    context.hasReactComponent?.("ui.inline-content") === true
      ? context.component<UiInlineContentProps>("ui.inline-content")
      : undefined;
  const content = Inline ? <Inline source={source} inline /> : source;
  if (context.hasReactComponent?.("ui.typography") === true) {
    const Typography = context.component<UiTypographyProps>("ui.typography");
    return (
      <Typography variant="paragraph" tone="secondary" className="mt-3 max-w-[var(--prose)]">
        {content}
      </Typography>
    );
  }
  return <p className="m-0 mt-3 max-w-[var(--prose)] text-body text-secondary">{content}</p>;
}

function SectionHeading({
  Header,
  title,
}: {
  readonly Header: UiComponentType<UiPageHeaderProps> | undefined;
  readonly title: string | undefined;
}): ReactElement | null {
  if (!Header || !title) return null;
  return <Header variant="section" titleStyle="sans" title={title} className="!mb-0" />;
}

function SourceSection({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeDefinitionProps;
}): ReactElement | null {
  if (raw.source === undefined) return null;
  const Header =
    context.hasReactComponent?.("ui.page-header") === true
      ? context.component<UiPageHeaderProps>("ui.page-header")
      : undefined;
  return (
    <section data-slot="source" className="mt-5 flex min-w-0 flex-col gap-2">
      <SectionHeading Header={Header} title={str(raw.sourceTitle)} />
      {raw.source as ReactNode}
    </section>
  );
}

function SchemaColumns({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeDefinitionProps;
}): ReactElement {
  const Header =
    context.hasReactComponent?.("ui.page-header") === true
      ? context.component<UiPageHeaderProps>("ui.page-header")
      : undefined;
  return (
    <div className="mt-5 grid min-w-0 grid-cols-1 gap-5 min-[741px]:grid-cols-2">
      <section className="flex min-w-0 flex-col gap-2">
        <SectionHeading Header={Header} title={str(raw.fieldsTitle)} />
        {raw.fields as ReactNode}
      </section>
      <section className="flex min-w-0 flex-col gap-2">
        <SectionHeading Header={Header} title={str(raw.relationsTitle)} />
        {raw.relations as ReactNode}
      </section>
    </div>
  );
}

function DefinitionSchema({
  context,
  raw,
}: {
  readonly context: UiComponentContext;
  readonly raw: UiTypeDefinitionProps;
}): ReactNode {
  if (context.hasReactComponent?.("ui.schema-view") === true) {
    const SchemaView = context.component<UiSchemaViewProps>("ui.schema-view");
    return (
      <SchemaView
        {...(raw.fieldsTitle !== undefined ? { fieldsTitle: raw.fieldsTitle } : {})}
        fields={raw.fields}
        {...(raw.relationsTitle !== undefined ? { relationsTitle: raw.relationsTitle } : {})}
        relations={raw.relations}
        {...(raw.schemaDiagram !== undefined ? { diagram: raw.schemaDiagram } : {})}
        {...(raw.schemaTitle !== undefined ? { diagramTitle: raw.schemaTitle } : {})}
      />
    );
  }
  return <SchemaColumns context={context} raw={raw} />;
}

export default function TypeDefinitionPlugin({
  context,
  props,
}: UiReactComponentProps<UiTypeDefinitionProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiTypeDefinitionProps;
  return (
    <section
      data-testid={str(raw.testId) ?? "type-definition"}
      className={cn("ui-type-definition cat-preview min-w-0 text-body text-ink", raw.className)}
    >
      <DefinitionHeader context={context} raw={raw} />
      <About context={context} raw={raw} />
      <DefinitionSchema context={context} raw={raw} />
      <SourceSection context={context} raw={raw} />
      {raw.children as ReactNode}
    </section>
  );
}
