/**
 * The top bar's run indicator (the design change of madarch-64o5.71): while a fill runs it says how far it is and opens
 * the runs page. Nothing is drawn when no run is live; the sidebar's «Запуски» is always the way in. The frame reads the
 * run once — its indicator and the sidebar's «+N still being written» counts are one answer — so this module holds the
 * read and the drawing apart.
 */
import type { ReactElement } from 'react';
import { ActivityIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ShellCompactAction } from './ui/shell.js';
import { noticeMoves, readFillRun, readFillStatus, useChangeStream, useCommandRead, type CommandRead, type FillRunDetail, type FillStatusAnswer } from './command.js';
import { RUNS_PAGE } from '../address.js';
import { FillEntry } from './fill-entry.js';

/** The fill the frame sees: the run while one is live, and null when none is. */
export interface LiveRun {
  readonly live: boolean;
  readonly run: FillRunDetail | null;
}

/** The live run, read once for the whole frame: the top bar's indicator and the sidebar's pending counts. */
export function useLiveRun(base: string): LiveRun & { readonly status: CommandRead<FillStatusAnswer> } {
  const status = useCommandRead<FillStatusAnswer>('fill-status', (signal) => readFillStatus(base, signal));
  const ready = status.data?.publication === 'published';
  const fill = status.data?.fill;
  const phase = fill?.runPhase ?? fill?.state;
  const requested = ready && (phase === 'queued' || phase === 'running' || phase === 'paused' || phase === 'cancelling');
  const detail = useCommandRead<{ run: FillRunDetail }>(`fill-run:${fill?.runId ?? ''}`, (signal) => readFillRun(base, fill!.runId as string, signal), requested && fill?.runId !== undefined);
  // The status poll can lag the run's own end; the run's state is the one that says whether it is still going.
  const runPhase = detail.data?.run.phase;
  const runLive = runPhase === undefined || runPhase === 'queued' || runPhase === 'running' || runPhase === 'paused' || runPhase === 'cancelling';
  const live = requested && runLive;
  // The store's committed run publications wake the frame (ALX-2181): the indicator and the sidebar's counts read the
  // run again then, and nothing reads it on a timer while the fill writes.
  useChangeStream(base, (notice) => {
    if (noticeMoves(notice, 'catalogue', 'run')) { status.reload(); if (requested) detail.reload(); }
  }, ready);
  return { live, run: live ? detail.data?.run ?? null : null, status };
}

/**
 * What the fill wrote of each kind so far, for the sidebar's «+K» (ALX-3148, item 7). The count is the run's own distinct
 * entities of that kind — what a reader sees grow in the tree — and never the engine's units left to work: a kind with
 * nothing written of it yet has no entry, so the sidebar draws no number and keeps the quiet activity mark the changed
 * kind already wears.
 */
export function grownByKind(run: FillRunDetail | null): Readonly<Record<string, number>> | undefined {
  if (run === null) return undefined;
  const grown: Record<string, number> = {};
  const counted = new Map<string, number>();
  for (const one of run.entityTotals ?? []) counted.set(one.kind, (counted.get(one.kind) ?? 0) + one.created);
  for (const [kind, count] of counted) if (count > 0) grown[kind] = count;
  return grown;
}

/** The top bar's indicator: how far the live run is, as one press to the runs page. */
export function RunIndicator({ live, run, open }: { readonly live: boolean; readonly run: FillRunDetail | null; readonly open: (path: string) => void }): ReactElement | null {
  const { t } = useTranslation();
  if (!live) return null;
  const words = run?.phase === 'cancelling' ? t('knowledge.fillRun.status.cancelling')
    : run?.phase === 'paused' ? t('fillSteps.indicatorPaused')
    : t('fillSteps.indicatorRunning');
  return (
    <ShellCompactAction showIcon icon={ActivityIcon} label={words} variant="outline" data-testid="run-indicator" onClick={() => open(RUNS_PAGE)} />
  );
}


/**
 * The top bar's one fill control (madarch-64o5.131, kept by madarch-64o5.136): the run's own state while a run goes,
 * «Заполнить…» otherwise. Never two controls: a fill that is running is shown by the indicator that replaces the press,
 * not beside it.
 */
export function FillControl({ run, open }: { readonly run: LiveRun; readonly open: (path: string) => void }): ReactElement | null {
  if (!run.live) return <FillEntry open={open} />;
  return <RunIndicator live run={run.run} open={open} />;
}
