import { t } from "./messages.ts";
import { useMemo, useState, type ReactElement, type SyntheticEvent } from "react";
import type { UiComponentContext, UiComponentNode } from "@madarch/contract-ui";
import { Alert, AlertDescription, Button, ChoiceMenu, Form, InlineGroup, Stack } from "@madarch/ui-primitives";
import { TargetPicker, useTargetCandidates } from "./relation-picker.tsx";
import { SlotHost } from "./slot-host.tsx";
import type { ParsedEditSchema } from "./schema-edit.ts";

interface AddRelProps {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly schema: ParsedEditSchema;
  readonly onLinked: () => void;
}

function useAddRelation({ context, prefix, entityId, schema, onLinked }: AddRelProps) {
  const [dir, setDir] = useState<"out" | "in">(schema.relationsOut.length ? "out" : "in");
  const relTypes = dir === "out" ? schema.relationsOut : schema.relationsIn;
  const [relType, setRelType] = useState<string>(relTypes[0] ?? "");
  const [targetId, setTargetId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeRel = relTypes.includes(relType) ? relType : (relTypes[0] ?? "");
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (!activeRel || !targetId.trim() || saving) return;
    setSaving(true);
    setError(null);
    const [fromId, toId] = dir === "out" ? [entityId, targetId.trim()] : [targetId.trim(), entityId];
    const input = { requestId: crypto.randomUUID(), relationType: activeRel, fromId, toId };
    void context
      .invoke(`${prefix}.relation.link`, input, context.signal)
      .then(() => {
        setSaving(false);
        setTargetId("");
        onLinked();
      })
      .catch((err: unknown) => {
        setSaving(false);
        setError(err instanceof Error ? err.message : "Failed to add relation.");
      });
  };
  return { dir, setDir, relTypes, activeRel, setRelType, targetId, setTargetId, saving, error, submit };
}

function DirectionControls({
  schema,
  dir,
  relTypes,
  activeRel,
  onDir,
  onRel,
}: {
  readonly schema: ParsedEditSchema;
  readonly dir: "out" | "in";
  readonly relTypes: readonly string[];
  readonly activeRel: string;
  readonly onDir: (next: "out" | "in") => void;
  readonly onRel: (next: string) => void;
}): ReactElement {
  const dirOpts = [
    ...(schema.relationsOut.length ? [{ value: "out", label: t("outgoing") }] : []),
    ...(schema.relationsIn.length ? [{ value: "in", label: t("incoming") }] : []),
  ];
  const relOpts = relTypes.map((r) => ({ value: r, label: r }));
  return (
    <InlineGroup gap={2}>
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
    </InlineGroup>
  );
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
  return (
    <Stack gap={2}>
      {state.error ? (
        <Alert variant="problem">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
      <Form onSubmit={state.submit}>
        <Stack gap={2}>
          <DirectionControls
            schema={props.schema}
            dir={state.dir}
            relTypes={state.relTypes}
            activeRel={state.activeRel}
            onDir={state.setDir}
            onRel={state.setRelType}
          />
          <TargetPicker
            colOptions={picker.colOptions}
            targetCol={picker.targetCol}
            candidates={picker.candidates}
            targetId={state.targetId}
            onCol={picker.setTargetCol}
            onTarget={state.setTargetId}
          />
          <Button type="submit" variant="default" size="default" disabled={state.saving} disabledReason={t("linking")}>
            {state.saving ? t("linking") : t("link")}
          </Button>
        </Stack>
      </Form>
    </Stack>
  );
}

export function AddRelationForm(props: AddRelProps): ReactElement {
  const node = useMemo<UiComponentNode>(
    () => ({
      componentId: "ui.card",
      instanceId: `object-rel-add-${props.entityId}`,
      props: { title: t("add-relation"), content: <AddRelationFormInner {...props} /> },
    }),
    [props],
  );
  return <SlotHost context={props.context} node={node} />;
}
