import { hashHref, type UiComponentContext, jsonObject } from "@madarch/contract-ui";
import type { Page } from "./model.ts";
import { available, fText, isCancellable, isRuleEnabled, runStatusOf, type Bindings, type Row } from "./rows.tsx";

type ActionBase = {
  readonly ctx: UiComponentContext;
  readonly b: Bindings;
  readonly page: Page;
  readonly rule: Row | undefined;
  readonly id: string;
  readonly refresh: () => void;
};
type StopProps = ActionBase & { readonly run: Row; readonly runId: string };
export function stopAction(props: StopProps): (() => void) | undefined {
  const { ctx, b, page, run, runId, refresh } = props;
  const op = b.operations?.run?.cancel;
  if (!op || !available(ctx, op) || !isCancellable(b, runStatusOf(b, run))) return undefined;
  return () => {
    void page.invokeResult(op, { id: runId }).then((result) => {
      if (result.ok) refresh();
    });
  };
}
type StartTarget = { readonly ruleId: string; readonly revision: string };
function startOp(ctx: UiComponentContext, b: Bindings): string | undefined {
  const op = b.operations?.run?.start;
  return op && available(ctx, op) ? op : undefined;
}
function restartTarget(rule: Row | undefined, id: string, b: Bindings): StartTarget | undefined {
  if (!rule || !isRuleEnabled(b, rule)) return undefined;
  const revision = fText(rule, b.ruleFields?.revision);
  if (!revision) return undefined;
  const ruleId = fText(rule, b.ruleFields?.id) || id;
  return { ruleId, revision };
}
type RestartProps = ActionBase & { readonly prefix?: string | undefined };
export function restartAction(props: RestartProps): (() => void) | undefined {
  const { ctx, b, page, rule, id, prefix, refresh } = props;
  const op = startOp(ctx, b);
  const target = restartTarget(rule, id, b);
  if (!op || !target) return undefined;
  return () => {
    void page.invokeResult(op, { id: target.ruleId, revision: target.revision }).then((result) => {
      if (!result.ok) return;
      const started = jsonObject(jsonObject(result.response)?.value);
      const startedId = fText(started, b.runFields?.id);
      if (startedId && prefix) {
        location.hash = hashHref(prefix, id, "runs", startedId);
        return;
      }
      refresh();
    });
  };
}
