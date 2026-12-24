import { useEffect } from "react";
import {
  hashHref,
  type OperationDispatch,
  type UiAlertProps,
  type UiButtonProps,
  type UiCollectionViewProps,
  type UiPageHeaderProps,
  type UiSkeletonProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { available, EmptyState, fText, isRuleEnabled, labelOf, workflowTitle, type Row } from "./rows.tsx";
import { buildRunsView } from "./table-view.ts";
import { RunDetails } from "./run-details.tsx";
import { WorkflowForm, type ViewProps } from "./workflow-form.tsx";

type Mode = "overview" | "run" | "settings" | "details";
const modeOf = (route?: readonly string[]): Mode => {
  const [part, runId] = [route?.[2], route?.[3]];
  if (part === "runs" && runId) return "details";
  return part === "run" || part === "settings" ? part : "overview";
};
const fromOnboarding = () => new URLSearchParams(location.hash.split("?")[1] ?? "").get("onboarding") === "1";

function History({ ctx, b, page, id }: ViewProps) {
  const Card = ctx.component("ui.card");
  const CollectionView = ctx.component<UiCollectionViewProps>("ui.collection-view");
  const runs = page.data?.runs.filter((run) => fText(run, b.runFields?.ruleId) === id) ?? [];
  const cancel = (row: Row) => {
    void page.invoke(b.operations?.run?.cancel, { id: fText(row, b.runFields?.id) });
  };
