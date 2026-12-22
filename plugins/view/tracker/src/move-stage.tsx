import { useState, type ReactElement } from "react";
import {
  createRequestId,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiObjectCardContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import {
  hasOperation,
  loadTaskStages,
  propString,
  propStringList,
  rowLabel,
  useAsyncState,
  type MoveStageConfig,
  type Row,
} from "./data.ts";
import { t } from "./messages.ts";

type StageState =
  | { readonly status: "loading" | "ambiguous" }
  | { readonly status: "ready"; readonly stages: readonly Row[] };

function useTaskStages(ctx: UiComponentContext, card: UiObjectCardContext, c: MoveStageConfig): StageState {
  const key = `${card.entityKind}:${card.id}:${String(card.revision ?? "")}:${c.stageOperation}:${c.milestoneKind}:${c.parentRelation}:${c.orderField}`;
  return useAsyncState<StageState>(
    ctx.signal,
    key,
    { status: "loading" },
    async (signal) => {
      const stages = await loadTaskStages(ctx, card.entityKind, card.id, c, signal);
      return stages ? { status: "ready", stages } : { status: "ambiguous" };
    },
    () => ({ status: "ambiguous" }),
  );
}

function StageButtons(p: {
  context: UiComponentContext;
  stages: readonly Row[];
  titles: readonly string[];
  busy: boolean;
  onMove: (id: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  if (!p.stages.length) return <p className="m-0 text-small text-muted">{t("no-stages")}</p>;
  return (
    <>
      <p className="m-0 text-small text-secondary">{t("choose-stage")}</p>
      <div className="flex flex-col gap-1.5">
        {p.stages.map((s) =>
          typeof s.id === "string" && s.id ? (
            <Button
              key={s.id}
              type="button"
              variant="outline"
              disabled={p.busy}
              onClick={() => {
                p.onMove(s.id as string);
              }}
            >
              {p.busy ? t("moving-stage") : rowLabel(s, p.titles) || s.id}
            </Button>
          ) : null,
        )}
      </div>
    </>
  );
}

async function invokeMove(ctx: UiComponentContext, card: UiObjectCardContext, op: string, toStageId: string) {
  await ctx.invoke(
    op,
    { taskId: card.id, toStageId, expectedVersion: card.revision, requestId: createRequestId() },
    ctx.signal,
  );
  card.reload();
}

function StagePickerBody(p: {
  context: UiComponentContext;
  card: UiObjectCardContext;
  config: MoveStageConfig;
  stages: readonly Row[];
}): ReactElement {
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const move = async (toStageId: string) => {
    if (busy || p.card.revision === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await invokeMove(p.context, p.card, p.config.moveOperation, toStageId);
    } catch {
      p.context.invalidateDiscovery?.();
      p.card.reload();
      setError(t("move-failed"));
    } finally {
      setBusy(false);
    }
  };
  if (p.card.revision === undefined) return <Alert variant="problem">{t("revision-required")}</Alert>;
  return (
    <div className="flex flex-col gap-2">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <StageButtons
        context={p.context}
        stages={p.stages}
        titles={p.config.titleFields}
        busy={busy}
        onMove={(id) => void move(id)}
      />
    </div>
  );
}

function MoveStageDialog(p: {
  context: UiComponentContext;
  card: UiObjectCardContext;
  config: MoveStageConfig;
}): ReactElement | null {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Dialog = p.context.component("ui.dialog");
  const state = useTaskStages(p.context, p.card, p.config);
  if (state.status !== "ready") return null;
  const trigger = (
    <Button type="button" variant="outline" size="default" disabled={p.card.revision === undefined}>
      {t("move-stage-action")}
    </Button>
  );
  return (
    <Dialog title={t("move-stage-action")} closeLabel={t("close")} trigger={trigger}>
      <StagePickerBody context={p.context} card={p.card} config={p.config} stages={state.stages} />
    </Dialog>
  );
}

export default function MoveStageAction({ context, props }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  const m = props ?? context.props;
  const c: MoveStageConfig = {
    moveOperation: propString(m, "moveOperation"),
    stageOperation: propString(m, "stageOperation"),
    milestoneKind: propString(m, "milestoneKind"),
    parentRelation: propString(m, "parentRelation"),
    titleFields: propStringList(m, "titleFields"),
    orderField: propString(m, "orderField"),
  };
  if (
    !card ||
    !hasOperation(context, c.moveOperation) ||
    !hasOperation(context, c.stageOperation) ||
    !c.milestoneKind ||
    !c.parentRelation
  )
    return null;
  return <MoveStageDialog context={context} card={card} config={c} />;
}
