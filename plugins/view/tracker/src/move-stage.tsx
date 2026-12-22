import { useEffect, useState, type ReactElement } from "react";
import {
  createRequestId,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiObjectCardContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { hasOperation, propString, readRecordDetail, readStagesForMilestone, type Row } from "./data.ts";
import { t } from "./messages.ts";

interface DialogProps {
  readonly title: string;
  readonly closeLabel: string;
  readonly trigger: ReactElement;
  readonly children: ReactElement;
}

interface StageState {
  readonly stages?: readonly Row[];
  readonly error?: string;
}

function parentMilestoneId(outgoing: readonly Row[]): string | undefined {
  const edge = outgoing.find((item) => item.relationType === "partOf" && typeof item.toId === "string");
  return typeof edge?.toId === "string" ? edge.toId : undefined;
}

function useTaskStages(context: UiComponentContext, card: UiObjectCardContext, stageOperation: string): StageState {
  const [state, setState] = useState<StageState>({});
  useEffect(() => {
    const controller = new AbortController();
    const onAbort = () => {
      controller.abort();
    };
    context.signal.addEventListener("abort", onAbort, { once: true });
    void readRecordDetail(context, card.entityKind, card.id, controller.signal)
      .then((detail) => {
        const milestoneId = detail ? parentMilestoneId(detail.outgoing) : undefined;
        return milestoneId ? readStagesForMilestone(context, stageOperation, milestoneId, controller.signal) : [];
      })
      .then(
        (stages) => {
          if (!controller.signal.aborted) setState({ stages });
        },
        () => {
          if (!controller.signal.aborted) setState({ stages: [], error: t("move-failed") });
        },
      );
    return () => {
      controller.abort();
      context.signal.removeEventListener("abort", onAbort);
    };
  }, [context, card.entityKind, card.id, card.revision, stageOperation]);
  return state;
}

function StageOptions(p: {
  context: UiComponentContext;
  stages: readonly Row[];
  busy: boolean;
  onSelect: (stageId: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  if (!p.stages.length) return <p className="m-0 text-small text-muted">{t("no-stages")}</p>;
  return (
    <>
      <p className="m-0 text-small text-secondary">{t("choose-stage")}</p>
      <div className="flex flex-col gap-1.5">
        {p.stages.map((stage) => {
          const id = typeof stage.id === "string" ? stage.id : "";
          if (!id) return null;
          const label = typeof stage.title === "string" && stage.title ? stage.title : id;
          return (
            <Button
              key={id}
              type="button"
              variant="outline"
              disabled={p.busy}
              onClick={() => {
                p.onSelect(id);
              }}
            >
              {p.busy ? t("moving-stage") : label}
            </Button>
          );
        })}
      </div>
    </>
  );
}

function StagePickerBody(p: {
  context: UiComponentContext;
  card: UiObjectCardContext;
  moveOperation: string;
  stages: readonly Row[] | undefined;
  loadError: string | undefined;
}): ReactElement {
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const move = async (toStageId: string) => {
    if (busy || p.card.revision === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await p.context.invoke(
        p.moveOperation,
        { taskId: p.card.id, toStageId, expectedVersion: p.card.revision, requestId: createRequestId() },
        p.context.signal,
      );
      p.card.reload();
    } catch {
      p.context.invalidateDiscovery?.();
      p.card.reload();
      setError(t("move-failed"));
    } finally {
      setBusy(false);
    }
  };
  const message = error ?? p.loadError;
  if (p.card.revision === undefined) return <Alert variant="problem">{t("revision-required")}</Alert>;
  if (!p.stages) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  return (
    <div className="flex flex-col gap-2">
      {message ? <Alert variant="problem">{message}</Alert> : null}
      <StageOptions context={p.context} stages={p.stages} busy={busy} onSelect={(id) => void move(id)} />
    </div>
  );
}

function MoveStageDialog(p: {
  context: UiComponentContext;
  card: UiObjectCardContext;
  moveOperation: string;
  stageOperation: string;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const Dialog = p.context.component<DialogProps>("ui.dialog");
  const { stages, error } = useTaskStages(p.context, p.card, p.stageOperation);
  return (
    <Dialog
      title={t("move-stage-action")}
      closeLabel={t("close")}
      trigger={
        <Button type="button" variant="outline" size="default" disabled={p.card.revision === undefined}>
          {t("move-stage-action")}
        </Button>
      }
    >
      <StagePickerBody
        context={p.context}
        card={p.card}
        moveOperation={p.moveOperation}
        stages={stages}
        loadError={error}
      />
    </Dialog>
  );
}

export default function MoveStageAction({ context, props }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  const merged = props ?? context.props;
  const moveOperation = propString(merged, "moveOperation", "task.move-stage");
  const stageOperation = propString(merged, "stageOperation", "stage.list");
  if (!card || !hasOperation(context, moveOperation) || !hasOperation(context, stageOperation)) return null;
  return (
    <MoveStageDialog context={context} card={card} moveOperation={moveOperation} stageOperation={stageOperation} />
  );
}
