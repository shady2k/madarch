import type { ReactElement } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";
import { ObjectEditForm } from "./edit-form.tsx";
import { RelationsEditor } from "./relations-editor.tsx";
import { parseEditSchema } from "./schema-edit.ts";
import type { CollectionPresentation } from "./sections.tsx";

export interface EmbeddedObjectProps {
  readonly mode?: "edit" | "relations";
  readonly prefix?: string;
  readonly owner?: string;
  readonly metadata?: CollectionPresentation;
  readonly id?: string;
  readonly entityId?: string;
  readonly entity?: Readonly<Record<string, unknown>>;
  readonly outgoing?: unknown;
  readonly incoming?: unknown;
  readonly rawSchema?: unknown;
  readonly onCancel?: () => void;
  readonly onSaved?: () => void;
  readonly onChanged?: () => void;
}

const noop = () => {};

function renderEdit(context: UiComponentContext, props: EmbeddedObjectProps): ReactElement | null {
  if (!props.metadata) return null;
  const fields = record(props.metadata.fields) as Readonly<Record<string, string>> | undefined;
  return (
    <ObjectEditForm
      context={context}
      prefix={props.prefix ?? ""}
      {...(props.owner ? { owner: props.owner } : {})}
      metadata={props.metadata}
      id={props.id ?? ""}
      entity={props.entity ?? {}}
      schema={parseEditSchema(props.rawSchema, fields)}
      onCancel={props.onCancel ?? noop}
      onSaved={props.onSaved ?? noop}
    />
  );
}

function renderRelations(context: UiComponentContext, props: EmbeddedObjectProps): ReactElement {
  return (
    <RelationsEditor
      context={context}
      prefix={props.prefix ?? ""}
      entityId={props.entityId ?? ""}
      outgoing={props.outgoing}
      incoming={props.incoming}
      schema={parseEditSchema(props.rawSchema)}
      onChanged={props.onChanged ?? noop}
    />
  );
}

export function renderEmbeddedMode(
  context: UiComponentContext,
  props: EmbeddedObjectProps | undefined,
): ReactElement | null {
  if (props?.mode === "edit") return renderEdit(context, props);
  return props?.mode === "relations" ? renderRelations(context, props) : null;
}
