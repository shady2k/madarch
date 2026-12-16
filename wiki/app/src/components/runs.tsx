
/**
 * The runs page (the design change of madarch-64o5.71): the history of fills, always reachable from the sidebar. A run's
 * own page stays separate; this page lists every run and offers the way back to the catalogue's selection mode.
 */
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { runPhaseFacet } from './run-phase.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Skeleton } from './ui/skeleton.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { ListItem, Paragraph, PlainList, Stack, TextLink } from './ui/typography.js';
import { durationWords, momentWords } from './format.js';
import { readFillRuns, useScopedChange, useCommandRead, type FillRunSummary } from './command.js';
import { catalogueSelectionAddress, runAddress } from '../address.js';
import type { SectionContext } from './types.js';

export function RunsSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t, i18n } = useTranslation();
  const language = (context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en');
  const read = useCommandRead('fill-runs', (signal) => readFillRuns(context.base, signal));
  useScopedChange(context.base, read.reload, 'catalogue', 'run');
  const labelOf = (kind: string): string | undefined => context.navigation?.kinds.find((one) => one.kind === kind)?.many;
  const selection = (run: FillRunSummary): string => {
    const kinds = (run.order ?? run.selected ?? []).map(labelOf).filter((label): label is string => label !== undefined);
    return kinds.length === 0 ? t('knowledge.fillRun.selectionUnknown') : kinds.join(', ');
  };
  return (
    <Stack grid gap={4} data-testid="runs-page">
      <Paragraph tone="secondary">{t('runs.intro')}</Paragraph>
      <Button variant="default" size="default" fit onClick={() => context.open(catalogueSelectionAddress())} data-testid="runs-new">
        {t('runs.newFill')}
      </Button>
      {read.error === null ? null : <Alert variant="problem" data-testid="runs-error"><AlertDescription>{read.error}</AlertDescription></Alert>}
      {read.data === null && read.error === null ? <Skeleton shape="row" role="status" aria-label={t('common.loading')} /> : null}
      {read.data !== null && read.data.runs.length === 0 ? <Paragraph small tone="muted" data-testid="runs-empty">{t('runs.none')}</Paragraph> : null}
      {read.data === null ? null : (
        <PlainList flush grid gap={2}>
          {read.data.runs.map((run) => {
            const failed = run.failedUnits;
            const live = ['queued', 'running', 'paused'].includes(run.phase);
            // A run's own line counts entities, never the engine's work units (madarch-64o5.106): a run that wrote nothing
            // says so, instead of reading as a publication of one unit after a long agent turn.
            const words = live ? t('runs.live') : run.recordCount > 0 ? t('knowledge.fillRun.records', { count: run.recordCount }) : t('knowledge.fillRun.result.nothing');
            return (
            <ListItem key={run.runId} variant="card" data-testid="runs-run" data-state={run.phase}>
              <Stack row wrap align="baseline" gapX={3} gapY={1}>
                <TextLink href={context.base + runAddress(run.runId)} onClick={(event) => { event.preventDefault(); context.open(runAddress(run.runId)); }} emphasis>
                  {momentWords(run.startedAt, language)}
                </TextLink>
                <Badge variant={runPhaseFacet(run.phase)} status>{t(`knowledge.fillRun.status.${run.phase}`, { defaultValue: run.phase })}</Badge>
                {run.finishedAt === null ? null : <Paragraph small tone="muted">{momentWords(run.finishedAt, language)}</Paragraph>}
              </Stack>
              <Paragraph small tone="secondary" space={{ top: 1 }} data-testid="runs-summary" data-records={run.recordCount}>
                {words}
                {' · '}{t('runs.took', { duration: durationWords(run.elapsedMs, language) })}
                {failed === 0 ? '' : ` · ${t('runs.failed', { count: failed })}`}
              </Paragraph>
              {/* The kinds a run asked for are one long sentence; a reader who wants them opens them. */}
              <Disclosure small space={{ top: 1 }}>
                <DisclosureSummary muted>{t('runs.kinds', { count: (run.order ?? run.selected ?? []).length })}</DisclosureSummary>
                <Paragraph small tone="muted" space={{ top: 1 }} data-testid="runs-selection">{selection(run)}</Paragraph>
              </Disclosure>
            </ListItem>
            );
          })}
        </PlainList>
      )}
    </Stack>
  );
}
