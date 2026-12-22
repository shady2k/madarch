import { readPresentation, relationLabel, relationSources, t } from "./messages.ts";
import { useMemo, useState, type ReactElement } from "react";
import {
  type UiAlertProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFormProps,
} from "@madarch/contract-ui";
import { TargetPicker, useTargetCandidates } from "./relation-picker.tsx";
import { RelationSubmitRow } from "./relation-submit.tsx";
import { useRelationWrite } from "./relation-write.tsx";
import type { ParsedEditSchema } from "./schema-edit.ts";

interface AddRelProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly schema: ParsedEditSchema;
  readonly onLinked: () => void;
  readonly onCancel?: () => void;
}

function useAddRelation({ context, prefix, entityId, schema, onLinked }: AddRelProps) {
  const [dir, setDir] = useState<"out" | "in">(schema.relationsOut.length ? "out" : "in");
  const relTypes = dir === "out" ? schema.relationsOut : schema.relationsIn;
  const [relType, setRelType] = useState<string>(relTypes[0] ?? "");
  const [targetId, setTargetId] = useState("");
  const write = useRelationWrite({
    context,
    prefix,
    entityId,
    action: "link",
    onCommitted: () => {
      setTargetId("");
      onLinked();
    },
  });
  const activeRel = relTypes.includes(relType) ? relType : (relTypes[0] ?? "");
  const submit = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (write.phase !== "idle") {
      void write.run();
      return;
    }
    if (!activeRel || !targetId.trim()) return;
    const [fromId, toId] = dir === "out" ? [entityId, targetId.trim()] : [targetId.trim(), entityId];
    void write.run({ relationType: activeRel, fromId, toId });
  };
  return { dir, setDir, relTypes, activeRel, setRelType, targetId, setTargetId, ...write, submit };
}

function DirectionControls({
  context,
  schema,
  dir,
  relTypes,
  activeRel,
  onDir,
  onRel,
}: {
  readonly context: UiComponentContext;
  readonly schema: ParsedEditSchema;
  readonly dir: "out" | "in";
  readonly relTypes: readonly string[];
  readonly activeRel: string;
  readonly onDir: (next: "out" | "in") => void;
  readonly onRel: (next: string) => void;
}): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const dirOpts = [
    ...(schema.relationsOut.length ? [{ value: "out", label: t("outgoing") }] : []),
    ...(schema.relationsIn.length ? [{ value: "in", label: t("incoming") }] : []),
  ];
  const relOpts = useRelationOptions(context, dir, relTypes);
  return (
    <div className="flex min-w-0 w-full max-w-full flex-wrap items-center gap-2">
      <ChoiceMenu
        label={t("direction")}
        value={dir}
        options={dirOpts}
        onChange={(v) => {
          onDir(v === "in" ? "in" : "out");
        }}
      />
      {relOpts.length ? (
        <ChoiceMenu label={t("relation-type")} value={activeRel} options={relOpts} onChange={onRel} />
      ) : null}
    </div>
  );
}

function useRelationOptions(context: UiComponentContext, dir: "out" | "in", relTypes: readonly string[]) {
  const sources = useMemo(() => relationSources(context.operations), [context.operations]);
  const preset = readPresentation(context.props?.presentation);
  const direction = dir === "out" ? ("forward" as const) : ("inverse" as const);
  const opts = { direction, sources, ...(preset ? { preset } : {}) };
  return relTypes.map((r) => ({ value: r, label: relationLabel(r, opts) }));
}

function useCollectionPicker(context: UiComponentContext) {
  const colOptions = useMemo(
    () =>
      context.operations
        .filter((op) => op.collection)
        .map((c) => ({ value: c.name, label: c.collection?.label ?? c.name })),
    [context.operations],
  );
  const [targetCol, setTargetCol] = useState<string>(colOptions[0]?.value ?? "");
  const candidates = useTargetCandidates(context, targetCol);
  return { colOptions, targetCol, setTargetCol, candidates };
}

function AddRelationFormInner(props: AddRelProps): ReactElement {
  const picker = useCollectionPicker(props.context);
  const state = useAddRelation(props);
  const Alert = props.context.component<UiAlertProps>("ui.alert");
  const Form = props.context.component<UiFormProps>("ui.form");
  return (
    <div className="flex min-w-0 w-full max-w-full flex-col gap-2">
      {state.error ? <Alert variant="problem">{state.error}</Alert> : null}
      <Form onSubmit={state.submit} className="min-w-0 w-full max-w-full">
        <fieldset className="flex min-w-0 w-full max-w-full flex-col gap-2" disabled={state.locked}>
          <DirectionControls
            context={props.context}
            schema={props.schema}
            dir={state.dir}
            relTypes={state.relTypes}
            activeRel={state.activeRel}
            onDir={state.setDir}
            onRel={state.setRelType}
          />
          <TargetPicker
            context={props.context}
            colOptions={picker.colOptions}
            targetCol={picker.targetCol}
            candidates={picker.candidates}
            targetId={state.targetId}
            onCol={picker.setTargetCol}
            onTarget={state.setTargetId}
          />
        </fieldset>
        <RelationSubmitRow
          context={props.context}
          state={state}
          label={relationActionLabel(state)}
          {...(props.onCancel ? { onCancel: props.onCancel } : {})}
        />
      </Form>
    </div>
  );
}

function relationActionLabel({ saving, phase }: ReturnType<typeof useRelationWrite>) {
  if (saving) return t("saving");
  if (phase === "check") return t("check-write");
  return phase === "retry" ? t("retry-link") : t("link");
}

export function AddRelationForm(props: AddRelProps): ReactElement {
  const Card = props.context.component("ui.card");
  return <Card title={t("add-relation")} content={<AddRelationFormInner {...props} />} />;
}
