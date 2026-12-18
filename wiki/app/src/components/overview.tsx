/**
 * The product's overview on its home page (madarch-64o5.83, the owner's fix (a) 10): who the product is, what needs a
 * person now, and how the last fill went — the three things a reader opens the home page for. It reads the answers the
 * frame already asks for (the open problems, the fill's status and its runs) and names the product's own page when no
 * one has written it yet.
 *
 * The fill's own card (madarch-64o5.133, the home as it was before PR #299): a running fill states how far it is and
 * the last thing it did; a failed run stays with its retry until the reader dismisses it; and a product whose graph
 * holds only part of a repository's history says so and offers the fill that reads the rest.
 */
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription, AlertTitle } from './ui/alert.js';
import { Button } from './ui/button.js';
import { Badge } from './ui/badge.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { InlineGroup, Paragraph, Stack, TextLink } from './ui/typography.js';
import {
  planKindsOf, readProblemsCount, useScopedChange, useCommandRead,
  type FillPlanView, type ProblemSummary,
} from './command.js';
import { fetchFillPlan, fetchFillRuns } from '../client.js';
import { durationWords, momentWords } from './format.js';
import { latestEventWords } from './run.js';
import { useLiveRun } from './run-indicator.js';
import { catalogueSelectionAddress, runAddress } from '../address.js';
import type { SectionContext } from './types.js';


/** Where the reader's dismissal of a failed run is kept: this tab, until the reader closes it. */
const DISMISS_KEY = 'madarch-fill-dismissed';

const dismissedRun = (): string | null => {
  try { return window.sessionStorage.getItem(DISMISS_KEY); } catch { return null; }
};

export function ProductOverviewSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t, i18n } = useTranslation();
  const language = context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en';
  const problems = useCommandRead<ProblemSummary>('problems-summary', (signal) => readProblemsCount(context.base, signal));
  const runs = useCommandRead('fill-runs', (signal) => fetchFillRuns(context.base, signal));
  const last = runs.data?.runs[0];
  // The live run is the frame's own read of it (`useLiveRun`): the top bar's indicator and this card share one entry, so
  // the same run is measured once and both places say the same count in the same words (madarch-64o5.136).
  const frameRun = useLiveRun(context.base);
  const status = frameRun.status;
  useScopedChange(context.base, problems.reload, 'catalogue', 'fact');
  useScopedChange(context.base, runs.reload, 'catalogue', 'run');
  const live = frameRun.live;
  const running = live ? frameRun.run ?? last : undefined;
  // The kind and plugin words of the last thing a running fill did, as its own run page writes them: the plan names the
  // plugins, and the frame's navigation names the kinds.
  const orderKey = planKindsOf(running ?? last).join(',');
  const plan = useCommandRead<{ plan: FillPlanView }>(`run-plan-labels:${orderKey}`, (signal) => fetchFillPlan(context.base, planKindsOf(running ?? last), false, signal), live && orderKey !== '');
  const labelOf = (kind: string): string | undefined => context.navigation?.kinds.find((one) => one.kind === kind)?.many;
  const pluginName = (name: string): string | undefined => {
    const labels = plan.data?.plan.plugins?.find((plugin) => plugin.name === name)?.labels;
    return labels?.[language] ?? labels?.['en'];
  };
  const [dismissed, setDismissed] = useState<string | null>(dismissedRun);
  // A number stands only on a successful answer: a request that failed, or has not answered yet, is "not known" — never
  // zero problems and never "no fill has run" said as fact (madarch-64o5.83, review P2).
  const notKnown = t('overview.notKnown');
  const problemsText = problems.error !== null || problems.data === null ? notKnown : t('overview.problems', { count: problems.data.open });
  const fillState: 'known' | 'none' | 'unknown' = runs.error !== null || runs.data === null ? 'unknown' : last === undefined ? 'none' : 'known';
  const lastWords = frameRun.run === null ? undefined : latestEventWords(frameRun.run, labelOf, pluginName, t);
  const failed = last !== undefined && last.phase === 'failed';
  const stopped = !live && !failed && (last?.phase === 'stopped' || status.data?.fill?.state === 'stopped' || status.data?.fill?.runPhase === 'stopped');
  const partial = !live && !failed && !stopped && (last?.phase === 'partial' || status.data?.fill?.runPhase === 'partial');
  const incomplete = ((status.data?.filled === true && status.data.incomplete === true) || partial) && !live && !failed && !stopped;
  const fillBadge = fillState === 'unknown'
    ? { variant: 'outline' as const, word: t('overview.fillUnknownLabel') }
    : fillState === 'none'
      ? { variant: 'outline' as const, word: t('overview.fillNone') }
      : failed
        ? { variant: 'attention' as const, word: t('overview.fillFailed') }
        : stopped
          ? { variant: 'key' as const, word: t('overview.fillStopped') }
          : partial
            ? { variant: 'key' as const, word: t('overview.fillPartial') }
            : running !== undefined
              ? { variant: 'proc' as const, word: t(running.phase === 'cancelling' ? 'knowledge.fillRun.status.cancelling' : 'overview.fillRunning') }
              : { variant: 'code' as const, word: t('overview.fillLabel') };
  return (
    <Stack data-testid="product-overview">
      <Card>
        <CardHeader><CardTitle>{t('overview.title')}</CardTitle></CardHeader>
        <CardContent>
          {/* The product's own page is written by an agent or a person; until then the home says so rather than nothing. */}
          <Paragraph data-testid="overview-description">{t('overview.description')}</Paragraph>
        </CardContent>
      </Card>
      <Stack layout="metrics">
        <Card data-testid="overview-problems-card">
          <CardHeader>
            <InlineGroup flush gapX={2} gapY={1}>
              <Badge variant="attention">{t('knowledge.facets.attention')}</Badge>
            </InlineGroup>
            <CardTitle>{t('overview.problemsLabel')}</CardTitle>
          </CardHeader>
          <CardContent>
            <TextLink href={context.base + '/p/problems'} onClick={(event) => { event.preventDefault(); context.open('/p/problems'); }} data-testid="overview-problems">
              {problemsText}
            </TextLink>
            {problems.busy && problems.data !== null ? <Paragraph small tone="muted" data-testid="overview-problems-updating">{t('loop.problemsUpdating')}</Paragraph> : null}
          </CardContent>
        </Card>
        <Card data-testid="overview-fill-card">
          <CardHeader>
            <InlineGroup flush gapX={2} gapY={1}>
              <Badge variant={fillBadge.variant}>{fillBadge.word}</Badge>
            </InlineGroup>
            <CardTitle>{t('overview.fillLabel')}</CardTitle>
          </CardHeader>
          <CardContent>
            <Stack>
              {fillState === 'unknown' ? <Paragraph data-testid="overview-fill-unknown">{t('overview.fillUnknown')}</Paragraph> : fillState === 'none' ? <Paragraph data-testid="overview-no-fill">{t('overview.noFill')}</Paragraph> : (
                <Paragraph>
                  <TextLink href={context.base + runAddress(last!.runId)} onClick={(event) => { event.preventDefault(); context.open(runAddress(last!.runId)); }} data-testid="overview-last-fill">
                    {t('overview.lastFill', { when: momentWords(last!.startedAt, language), count: last!.totalUnits, duration: durationWords(last!.elapsedMs, language) })}
                  </TextLink>
                </Paragraph>
              )}
              {running === undefined ? null : (
                <Stack data-testid="overview-fill-running">
                  <Paragraph data-testid="overview-fill-counts">{t(running.phase === 'cancelling' ? 'knowledge.fillRun.status.cancelling' : running.phase === 'paused' ? 'navigation.runPaused' : 'navigation.runGoing', {
                    done: running.publishedUnits, total: 'units' in running ? running.units.length : running.totalUnits,
                  })}</Paragraph>
                  {lastWords === undefined ? null : <Paragraph data-testid="overview-fill-last">{lastWords}</Paragraph>}
                </Stack>
              )}
            </Stack>
          </CardContent>
        </Card>
      </Stack>
      {!failed || last === undefined || dismissed === last.runId ? null : (
        <Alert variant="problem" data-testid="overview-fill-failed">
          <AlertTitle>{t('knowledge.fillRun.failed')}</AlertTitle>
          <AlertDescription>
            <Paragraph>{t('knowledge.fillRun.final.failed')}</Paragraph>
            <Paragraph>{t('knowledge.fillRun.next.retry')}</Paragraph>
            <InlineGroup>
              <Button variant="default" size="default" onClick={() => context.open(catalogueSelectionAddress([]))} data-testid="overview-fill-retry">{t('knowledge.fillRun.next.retryAction')}</Button>
              <Button variant="ghost" size="default" onClick={() => { try { window.sessionStorage.setItem(DISMISS_KEY, last.runId); } catch { /* the dismissal lasts for this page */ } setDismissed(last.runId); }} data-testid="overview-fill-dismiss">{t('knowledge.writer.dismiss')}</Button>
            </InlineGroup>
          </AlertDescription>
        </Alert>
      )}
      {!stopped ? null : (
        <Card data-testid="overview-fill-stopped">
          <CardHeader><CardTitle>{t('knowledge.stoppedTitle')}</CardTitle></CardHeader>
          <CardContent>
            <Paragraph>{t('knowledge.stoppedDescription')}</Paragraph>
            <Button variant="default" size="default" onClick={() => context.open(catalogueSelectionAddress([]))} data-testid="overview-fill-continue">{t('knowledge.fillPage.open')}</Button>
          </CardContent>
        </Card>
      )}
      {!incomplete ? null : (
        <Card data-testid="overview-fill-incomplete">
          <CardHeader><CardTitle>{t(partial ? 'knowledge.partialTitle' : 'knowledge.incompleteTitle')}</CardTitle></CardHeader>
          <CardContent>
            <Paragraph>{t(partial ? 'knowledge.partialDescription' : 'knowledge.incomplete')}</Paragraph>
            <Button variant="default" size="default" onClick={() => context.open(catalogueSelectionAddress([]))} data-testid="overview-fill-continue">{t('knowledge.fillPage.open')}</Button>
          </CardContent>
        </Card>
      )}
    </Stack>
  );
}
