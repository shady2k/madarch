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

interface StageChoice {
  readonly id: string;
  readonly label: string;
  readonly order: number;
}
const hasOp = (ctx: UiComponentContext, name: string) => ctx.operations.some((o) => o.name === name);
function stageText(row: object | undefined, key: string): string {
  const value = record(row)?.[key];
  return typeof value === "string" ? value.trim() : "";
}
function stageChoice(row: object): StageChoice | undefined {
  const fields = record(row);
  const id = fields?.id;
  if (typeof id !== "string" || !id) return undefined;
  return {
    id,
    label: stageText(row, "name") || stageText(row, "title") || id.trim(),
    order: typeof fields.order === "number" ? fields.order : Number.MAX_SAFE_INTEGER,
  };
}

const STAGE_PAGE_LIMIT = 100;

async function readStagesForMilestone(
  ctx: UiComponentContext,
  milestoneId: string,
  signal: AbortSignal,
): Promise<StageChoice[]> {
  const items: StageChoice[] = [];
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
    const page = Array.isArray(res?.items) ? res.items.map(record).filter((value) => value !== undefined) : [];
    items.push(...page.flatMap((row) => stageChoice(row) ?? []));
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
  const hits = [...new Set(out.map((e) => stageText(e, "toId") || stageText(e, "id")).filter(Boolean))];
  if (hits.length !== 1) return null;
  const milestoneId = hits[0];
  if (!milestoneId) return null;
  const items = await readStagesForMilestone(ctx, milestoneId, signal);
  return [...items].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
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
  stages: readonly StageChoice[];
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
  return (
    <div className="flex flex-col gap-2">
      {st.error ? <Alert variant="problem">{st.error}</Alert> : null}
      <p className="m-0 text-small text-secondary">{t("choose-stage")}</p>
      <div className="flex flex-col gap-1.5">
        {stages.map((s) => (
          <Button key={s.id} type="button" variant="outline" disabled={st.busy} onClick={() => void move(s.id)}>
            {st.busy ? t("moving-stage") : s.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

export default function MoveStageAction({ context }: UiReactComponentProps): ReactElement | null {
  const card = context.objectCard;
  const [stages, setStages] = useState<readonly StageChoice[] | null>(null);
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
