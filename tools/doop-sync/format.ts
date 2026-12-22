import type { DriftReport, TokenDriftItem } from "./drift.ts";
import type { ParsedPullResult } from "./pull-parser.ts";
import type { StorybookSyncPlan } from "./storybook.ts";
import type { SyncPlan } from "./sync.ts";

const fmtItem = (item: TokenDriftItem): string => {
  const ctx = item.context ? ` (${item.context})` : "";
  const [doopVal, codeVal] = [item.doopValue ?? "", item.codeValue ?? ""];
  if (item.kind === "dark_block_mismatch")
    return `  [dark_block_mismatch] ${item.name}: media=${doopVal} selector=${codeVal}`;
  if (item.kind === "missing_in_code") return `  [missing_in_code] ${item.mode}${ctx} ${item.name}: doop=${doopVal}`;
  return `  [changed] ${item.mode}${ctx} ${item.name}: code=${codeVal} doop=${doopVal}`;
};

export function formatDriftText(report: DriftReport): string {
  const { tokens: t, components: c } = report;
  const header = `Doop drift report (canvas ${report.canvasId}): ${report.hasDrift ? "DRIFT" : "OK"}`;
  const tokSum = `Tokens: matched=${String(t.matched)} changed=${String(t.changed.length)} missing_in_code=${String(t.missingInCode.length)} dark_block_mismatches=${String(t.darkBlockMismatches.length)} code_only=${String(t.codeOnly.length)}`;
  const cmpSum = `Components: synced=${String(c.synced.length)} draft=${String(c.draft.length)} legacy_v1=${String(c.legacyV1.length)} unlinked=${String(c.unlinked.length)} duplicate_bindings=${String(c.duplicateBindings.length)} revision_warnings=${String(c.revisionWarnings.length)} unlinked_plugins=${String(c.unlinkedPlugins.length)}`;
  return [
    header,
    tokSum,
    ...t.changed.map(fmtItem),
    ...t.missingInCode.map(fmtItem),
    ...t.darkBlockMismatches.map(fmtItem),
    ...(t.codeOnly.length > 0 ? [`  [code_only] ${t.codeOnly.join(", ")}`] : []),
    cmpSum,
    ...(c.unlinkedPlugins.length > 0 ? [`  [unlinked_plugins] ${c.unlinkedPlugins.join(", ")}`] : []),
    ...c.duplicateBindings.map((item) => `  [duplicate_binding] ${item}`),
    ...c.missingPluginTargets.map((item) => `  [missing_plugin_target] ${item}`),
    ...c.missingInSnapshot.map((item) => `  [missing_in_snapshot] ${item}`),
    ...c.revisionMismatches.map(
      (m) =>
        `  [revision_mismatch] ${m.plugin} (${m.id}): approved=${m.approvedRevision} snapshot=${m.snapshotRevision}`,
    ),
    ...c.revisionWarnings.map((w) => `  [revision_warning] ${w.kind}: ${w.message}`),
  ].join("\n");
}

export function formatSyncText(plan: SyncPlan, write: boolean): string {
  const label = write ? "WRITE" : "DRY-RUN";
  return [
    `Doop token sync (${label}): updates=${String(plan.edits.length)} errors=${String(plan.errors.length)} skipped_aliases=${String(plan.skippedAliases.length)} code_only=${String(plan.codeOnly.length)} missing_in_code=${String(plan.missingInCode.length)}`,
    ...plan.errors.map((e) => `  [error] ${e.mode} ${e.name}: ${e.reason}`),
    ...plan.edits.map((e) => `  [update] ${e.mode} ${e.name}: ${e.oldValue} -> ${e.newValue}`),
    ...plan.skippedAliases.map((item) => `  [skip_alias] ${item}`),
    ...plan.missingInCode.map(
      (item) => `  [${item.reason}] ${item.mode} (${item.context}) ${item.name}: ${item.value}`,
    ),
  ].join("\n");
}

export function formatPullText(result: ParsedPullResult): string {
  const header = `Doop pull metadata (canvas ${result.canvasId ?? "<unspecified>"}): components=${String(result.components.length)} revision_warnings=${String(result.revisionWarnings.length)}`;
  return [
    header,
    ...result.components.map(
      (c) =>
        `  [${c.id}] ${c.name} rev=${c.revision === undefined || c.revision === null ? "<missing>" : String(c.revision)}`,
    ),
    ...result.revisionWarnings.map((w) => `  [revision_warning] ${w.kind}: ${w.message}`),
  ].join("\n");
}

export function formatStorybookPlanText(plan: StorybookSyncPlan): string {
  const s = plan.summary;
  const header = `Doop storybook sync (dry-run, write_allowed=false, canvas ${plan.canvasId}): total=${String(s.total)} with_stories=${String(s.withStories)} needs_stories=${String(s.needsStories)} ready_to_link=${String(s.readyToLink)} ready_to_sync=${String(s.readyToSync)} revision_changed=${String(s.revisionChanged)} in_sync=${String(s.inSync)} missing_in_snapshot=${String(s.missingInSnapshot)} missing_revision=${String(s.missingRevision)} skipped=${String(s.skipped)}`;
  const lines = plan.components.map((c) => {
    const rev = c.snapshotRevision ?? (c.action === "missing_in_snapshot" ? "<missing-target>" : "<none>");
    const id = c.doopComponentId ?? "<unlinked>";
    return `  [${c.action}] ${c.plugin} id=${id} rev=${rev} stories=${String(c.storyFiles.length)}`;
  });
  return [header, ...lines].join("\n");
}
