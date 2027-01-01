import { useEffect, useState, type ReactElement } from "react";
import { createRequestId, record } from "@madarch/contract-ui";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiObjectCardContext,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Row = Record<string, unknown>;
const hasOp = (ctx: UiComponentContext, name: string) => ctx.operations.some((o) => o.name === name);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const labelOf = (r: Row) => str(r.name) || str(r.title) || str(r.id);

async function isMilestone(ctx: UiComponentContext, id: string, signal: AbortSignal): Promise<string> {
  const res = record(await ctx.invoke("graph.show", { id }, signal).catch(() => null));
  return res?.status === "found" && res.type === "milestone" ? id : "";
}

async function loadStages(ctx: UiComponentContext, id: string, signal: AbortSignal) {
  const nb = record(await ctx.invoke("graph.neighbors", { id, direction: "out", relationType: "partOf" }, signal));
  const out = Array.isArray(nb?.items) ? nb.items.map(record) : [];
  const ids = [...new Set(out.map((e) => str(e?.toId)).filter(Boolean))];
  const hits = (await Promise.all(ids.map((m) => isMilestone(ctx, m, signal)))).filter(Boolean);
  if (hits.length !== 1) return null;
  const res = record(
    await ctx.invoke("graph.search", { type: "stage", filter: { partOf: hits[0] }, limit: 500 }, signal),
  );
  const items = Array.isArray(res?.items) ? res.items.map(record).filter((x): x is Row => Boolean(x)) : [];
  const ord = (r: Row) => (typeof r.order === "number" ? r.order : Number.MAX_SAFE_INTEGER);
  return [...items].sort((a, b) => ord(a) - ord(b) || labelOf(a).localeCompare(labelOf(b)));
}

async function runMove(ctx: UiComponentContext, card: UiObjectCardContext, toStageId: string) {
  const input = { taskId: card.id, toStageId, expectedVersion: card.revision, requestId: createRequestId() };
  try {
    await ctx.invoke("task.move-stage", input, ctx.signal);
    card.reload();
    return undefined;
  } catch {
    ctx.invalidateDiscovery?.();
    card.reload();
    return t("move-failed");
  }
}

function StagePickerBody({
  ctx,
  card,
  stages,
}: {
  ctx: UiComponentContext;
  card: UiObjectCardContext;
  stages: readonly Row[];
}): ReactElement {
  const [Alert, Button] = [ctx.component<UiAlertProps>("ui.alert"), ctx.component<UiButtonProps>("ui.button")];
  const [st, setSt] = useState<{ busy: boolean; error?: string | undefined }>({ busy: false });
  const move = async (id: string) => {
    if (st.busy || card.revision === undefined) return;
    setSt({ busy: true });
    setSt({ busy: false, error: await runMove(ctx, card, id) });
  };
  if (card.revision === undefined) return <Alert variant="problem">{t("revision-required")}</Alert>;
  if (!stages.length) return <p className="m-0 text-small text-muted">{t("no-stages")}</p>;
  const rows = stages.filter((s): s is Row & { id: string } => typeof s.id === "string" && Boolean(s.id));
  return (
    <div className="flex flex-col gap-2">
      {st.error ? <Alert variant="problem">{st.error}</Alert> : null}
      <p className="m-0 text-small text-secondary">{t("choose-stage")}</p>
      <div className="flex flex-col gap-1.5">
        {rows.map((s) => (
          <Button key={s.id} type="button" variant="outline" disabled={st.busy} onClick={() => void move(s.id)}>
            {st.busy ? t("moving-stage") : labelOf(s)}
          </Button>
        ))}
      </div>
    </div>
  );
}

export default function MoveStageAction({ context }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  const [stages, setStages] = useState<readonly Row[] | null>(null);
  const ok = Boolean(card && hasOp(context, "task.move-stage") && hasOp(context, "graph.search"));
  useEffect(() => {
    if (!ok || !card) return;
    const ctrl = new AbortController();
    void loadStages(context, card.id, ctrl.signal).then(
      (s) => {
        if (!ctrl.signal.aborted) setStages(s);
      },
      () => {
        if (!ctrl.signal.aborted) setStages(null);
      },
    );
    return () => {
      ctrl.abort();
    };
  }, [context, card?.id, card?.revision, ok]);
  if (!ok || !card || !stages) return null;
  const [Button, Dialog] = [context.component<UiButtonProps>("ui.button"), context.component("ui.dialog")];
  const trigger = (
    <Button type="button" variant="outline" size="default" disabled={card.revision === undefined}>
      {t("move-stage-action")}
    </Button>
  );
  return (
    <Dialog title={t("move-stage-action")} closeLabel={t("close")} trigger={trigger}>
      <StagePickerBody ctx={context} card={card} stages={stages} />
    </Dialog>
  );
}
