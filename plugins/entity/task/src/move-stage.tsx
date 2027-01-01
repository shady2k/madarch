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

const STAGE_PAGE_LIMIT = 100;

async function readStagesForMilestone(
  ctx: UiComponentContext,
  milestoneId: string,
  signal: AbortSignal,
): Promise<Row[]> {
  const items: Row[] = [];
  for (let offset = 0; ; ) {
    const res = record(
      await ctx.invoke(
        "graph.search",
        {
          type: "stage",
          relations: [{ originId: milestoneId, key: "partOf", direction: "in" }],
          limit: STAGE_PAGE_LIMIT,
          offset,
        },
        signal,
      ),
    );
    const page = Array.isArray(res?.items) ? res.items.map(record).filter((x): x is Row => Boolean(x)) : [];
    items.push(...page);
    offset += page.length;
    const total = typeof res?.total === "number" ? res.total : offset;
    if (!page.length || offset >= total) return items;
  }
}

async function loadStages(ctx: UiComponentContext, id: string, signal: AbortSignal) {
  const nb = record(
    await ctx.invoke(
      "graph.neighbors",
      { id, direction: "out", relationTypes: ["partOf"], nodeTypes: ["milestone"] },
      signal,
    ),
  );
  const out = Array.isArray(nb?.items) ? nb.items.map(record) : [];
  const hits = [...new Set(out.map((e) => str(e?.toId) || str(e?.id)).filter(Boolean))];
  if (hits.length !== 1) return null;
  const milestoneId = hits[0];
  if (!milestoneId) return null;
  const items = await readStagesForMilestone(ctx, milestoneId, signal);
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
