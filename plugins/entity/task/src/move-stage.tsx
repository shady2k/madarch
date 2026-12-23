import { useEffect, useState, type ReactElement } from "react";
import { createRequestId, record, type UiAlertProps, type UiButtonProps, type UiComponentContext, type UiObjectCardContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Row = Record<string, unknown>;
const hasOp = (ctx: UiComponentContext, name: string) => ctx.operations.some((o) => o.name === name);
const labelOf = (r: Row) =>
  (typeof r.name === "string" && r.name.trim()) || (typeof r.title === "string" && r.title.trim()) || (typeof r.id === "string" ? r.id : "");

async function loadStages(ctx: UiComponentContext, card: UiObjectCardContext, signal: AbortSignal) {
  const detail = record(await ctx.invoke("task.get", { id: card.id }, signal));
  const out = Array.isArray(detail?.outgoing) ? detail.outgoing.map((x) => record(x)).filter(Boolean) : [];
  const parents = [...new Set(out.filter((e) => e?.relationType === "partOf" && e.active !== false).map((e) => (typeof e?.toId === "string" ? e.toId : "")).filter(Boolean))];
  const hits = await Promise.all(parents.map(async (id) => ((await ctx.invoke("milestone.get", { id }, signal).catch(() => null)) ? id : "")));
  const msId = hits.filter(Boolean);
  if (msId.length !== 1) return null;
  const res = record(await ctx.invoke("stage.list", { partOf: msId[0], limit: 500 }, signal));
  const items = Array.isArray(res?.items) ? res.items.map((x) => record(x)).filter((x): x is Row => Boolean(x)) : [];
  const ord = (r: Row) => (typeof r.order === "number" ? r.order : Number.MAX_SAFE_INTEGER);
  return [...items].sort((a, b) => ord(a) - ord(b) || labelOf(a).localeCompare(labelOf(b)));
}

function useMoveStage(ctx: UiComponentContext, card: UiObjectCardContext) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const move = async (toStageId: string) => {
    if (busy || card.revision === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await ctx.invoke("task.move-stage", { taskId: card.id, toStageId, expectedVersion: card.revision, requestId: createRequestId() }, ctx.signal);
      card.reload();
    } catch {
      ctx.invalidateDiscovery?.();
      card.reload();
      setError(t("move-failed"));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, move };
}

function StagePickerBody(p: { context: UiComponentContext; card: UiObjectCardContext; stages: readonly Row[] }): ReactElement {
  const [Alert, Button] = [p.context.component<UiAlertProps>("ui.alert"), p.context.component<UiButtonProps>("ui.button")];
  const { busy, error, move } = useMoveStage(p.context, p.card);
  if (p.card.revision === undefined) return <Alert variant="problem">{t("revision-required")}</Alert>;
  if (!p.stages.length) return <p className="m-0 text-small text-muted">{t("no-stages")}</p>;
  return (
    <div className="flex flex-col gap-2">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <p className="m-0 text-small text-secondary">{t("choose-stage")}</p>
      <div className="flex flex-col gap-1.5">
        {p.stages.map((s) =>
          typeof s.id === "string" && s.id ? (
            <Button key={s.id} type="button" variant="outline" disabled={busy} onClick={() => void move(s.id as string)}>
              {busy ? t("moving-stage") : labelOf(s)}
            </Button>
          ) : null,
        )}
      </div>
    </div>
  );
}

export default function MoveStageAction({ context }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  const [stages, setStages] = useState<readonly Row[] | null>(null);
  const ok = Boolean(card && hasOp(context, "task.move-stage") && hasOp(context, "stage.list"));
  useEffect(() => {
    if (!ok || !card) return;
    const ctrl = new AbortController();
    void loadStages(context, card, ctrl.signal).then((s) => { if (!ctrl.signal.aborted) setStages(s); }, () => { if (!ctrl.signal.aborted) setStages(null); });
    return () => { ctrl.abort(); };
  }, [context, card?.id, card?.revision, ok]);
  if (!ok || !card || !stages) return null;
  const [Button, Dialog] = [context.component<UiButtonProps>("ui.button"), context.component("ui.dialog")];
  const trigger = <Button type="button" variant="outline" size="default" disabled={card.revision === undefined}>{t("move-stage-action")}</Button>;
  return <Dialog title={t("move-stage-action")} closeLabel={t("close")} trigger={trigger}><StagePickerBody context={context} card={card} stages={stages} /></Dialog>;
}
