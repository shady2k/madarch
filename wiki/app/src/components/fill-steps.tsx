import type { FillStep, FillStepChangePage, FillStepOutcome } from '../../../../src/model/fill-step-view.js';
import { Fragment, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { entityAddress, entityJournalAddress, logsAddress, runAddress } from '../address.js';
import { fetchFillStepChanges } from '../client.js';
import type { FillStepCounters } from './command.js';
import { follow } from './relations.js';
import type { SectionContext } from './types.js';
import { Badge, type BadgeVariant } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { Progress } from './ui/progress.js';
import { TechnicalText } from './ui/technical-text.js';
import { InlineGroup, ListItem, Paragraph, PlainList, Stack, Text, TextLink } from './ui/typography.js';

type Navigation = Pick<SectionContext, 'base' | 'open'>;
type Question = NonNullable<FillStep['questions']>[number];
const stateFacet: Record<FillStep['state'], BadgeVariant> = {
  pending: 'outline', ready: 'arch', waiting: 'key', running: 'proc', settled: 'code',
};
const outcomeFacet: Record<FillStepOutcome, BadgeVariant> = {
  completed: 'code', unchanged: 'outline', 'confirmed-empty': 'outline', 'insufficient-evidence': 'key',
  inapplicable: 'outline', question: 'key', failure: 'attention',
};
const changeTypes = ['created', 'updated', 'retired'] as const;

export function FillStepQuestions({ questions, navigation }: { questions: readonly Question[]; navigation: Navigation }): ReactElement {
  const { t } = useTranslation();
  return <PlainList flush data-testid="fill-step-questions">
    {questions.map(question => <ListItem key={question.id} small>
      <TextLink href={navigation.base + question.address} {...follow(navigation.open, question.address)}>
        <Text breakAll>{t('common.quoted', { text: question.quote })}</Text>
      </TextLink>
    </ListItem>)}
  </PlainList>;
}

export function FillStepSummary({ steps, counters, navigation }: {
  steps: readonly FillStep[]; counters: FillStepCounters; navigation: Navigation;
}): ReactElement {
  const { t } = useTranslation();
  const questions = [...new Map(steps.flatMap(step => step.questions ?? []).map(question => [question.id, question])).values()];
  // The plan can add steps during a run, so counts do not represent a completion percentage.
  return <Stack grid gap={2}>
    <InlineGroup flush data-testid="fill-step-counters">
      <Badge status variant="code">{t('fillSteps.settledCount', { count: counters.settled })}</Badge>
      <Badge status variant="proc">{t('fillSteps.runningCount', { count: counters.running })}</Badge>
      <Badge status variant="key">{t('fillSteps.waitingCount', { count: counters.waiting })}</Badge>
      <Badge status variant="arch">{t('fillSteps.queuedCount', { count: counters.pending + counters.ready })}</Badge>
      <Badge status>{t('fillSteps.checkCount', { count: steps.filter(step => step.addedCheck !== null).length })}</Badge>
    </InlineGroup>
    {questions.length === 0 ? null : <Stack grid gap={1}>
      <Text emphasis>{t('fillSteps.outcome.question')}</Text>
      <FillStepQuestions questions={questions} navigation={navigation} />
    </Stack>}
  </Stack>;
}

function FillStepChangeList({ initial, initialCursor, navigation, runId, step }: {
  initial: FillStepChangePage['items']; initialCursor?: string; navigation: Navigation; runId?: string; step: string;
}): ReactElement {
  const { t } = useTranslation();
  const [page, setPage] = useState<FillStepChangePage>({ items: [], nextCursor: initialCursor ?? null });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const loadMore = async () => {
    if (runId === undefined || page.nextCursor === null || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const next = await fetchFillStepChanges(navigation.base, runId, step, page.nextCursor);
      setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return <>
    <PlainList flush space={{ top: 2 }}>
      {[...initial, ...page.items].map(({ type, change }) => {
        const href = type === 'retired'
          ? entityJournalAddress(change.kind, change.vertexUid, change.journal.runId)
          : entityAddress(change.kind, change.vertexUid);
        return <ListItem key={JSON.stringify([type, change.journal.assertionUid, change.journal.unitId, change.journal.generation])} small>
          {t(`fillSteps.change.${type}`, { count: 1 })}{t('common.separator')}
          <TextLink href={navigation.base + href} {...follow(navigation.open, href)}>
            <Text mono breakWords>{change.kind}/{change.vertexUid}</Text>
          </TextLink>
        </ListItem>;
      })}
    </PlainList>
    {failed ? <Paragraph small role="alert">{t('fillSteps.loadChangesFailed')}</Paragraph> : null}
    {page.nextCursor === null || runId === undefined ? null
      : <Button type="button" size="sm" fit space={{ top: 2 }} onClick={() => void loadMore()}
        disabled={loading} disabledReason={t('fillSteps.loadingChanges')}>{t('fillSteps.loadMoreChanges')}</Button>}
  </>;
}

function FillStepChanges({ changes, navigation, runId, step }: {
  changes: FillStep['changes']; navigation: Navigation; runId?: string; step: string;
}): ReactElement {
  const { t } = useTranslation();
  const items = changes.items ?? changeTypes.flatMap(type => changes[type].map(change => ({ type, change })));
  const counts = changes.counts;
  const labels = changeTypes.flatMap(type => {
    const count = counts?.[type] ?? items.filter(item => item.type === type).length;
    return count === 0 ? [] : [{ type, label: t(`fillSteps.change.${type}`, { count }) }];
  });
  const summary = labels.length === 0 ? t('fillSteps.zeroChanges') : labels.map(({ label }) => label).join(t('common.separator'));
  return <Stack grid gap={1}>
    {items.length === 0
      ? changes.availability === 'complete' ? <Paragraph small tone="muted">{summary}</Paragraph> : null
      : <Disclosure data-testid="fill-step-changes">
        <DisclosureSummary small>
          {labels.length === 0 ? summary : labels.map(({ type, label }) => (
            <Fragment key={type}>
              <Badge variant={type === 'retired' ? 'key' : type === 'updated' ? 'arch' : 'code'}>{label}</Badge>{' '}
            </Fragment>
          ))}
        </DisclosureSummary>
        <FillStepChangeList key={changes.nextCursor} initial={items} initialCursor={changes.nextCursor}
          navigation={navigation} runId={runId} step={step} />
      </Disclosure>}
    {changes.availability === 'complete' ? null : <Paragraph small tone="muted">
      {t(changes.availability === 'partial' ? 'fillSteps.changesPartial' : 'fillSteps.changesUnavailable')}
    </Paragraph>}
  </Stack>;
}

export function FillSteps({ steps, navigation, kindName, pluginName, runId }: {
  steps: readonly FillStep[]; navigation: Navigation;
  kindName: (kind: string) => string | undefined; pluginName: (plugin: string) => string | undefined;
  runId?: string;
}): ReactElement {
  const { t } = useTranslation();
  const labels = new Map(steps.map(step => {
    const kind = step.kind === null ? null : kindName(step.kind) ?? step.kind;
    const plugin = step.plugin === null ? null : pluginName(step.plugin) ?? step.plugin;
    return [step.stepKey, [kind, plugin].filter(value => value !== null).join(t('common.separator')) ||
      t(`knowledge.fillRun.stage.${step.stage}`, { defaultValue: step.stage })];
  }));
  const states = new Map(steps.map(step => [step.stepKey, step.state]));
  const names = (keys: readonly string[]) => keys.map(key => labels.get(key) ?? key).join(', ');
  // The server's order is stable across attempts. A keyed row retains its native disclosure and focused descendants.
  return <PlainList flush grid gap={2} data-testid="fill-steps">
    {[...steps].sort((a, b) => a.order - b.order).map(step => {
      const questions = step.questions ?? [];
      const skipped = step.state === 'settled' && step.outcome === null && (step.attempt === 0 || step.wait !== null);
      const waitingOn = step.state === 'waiting' ? step.dependsOn.filter(key => states.get(key) !== 'settled') : [];
      const executor = step.executorType === null ? null : t(`fillSteps.executor.${step.executorType}`);
      const sourceRun = step.reuse === null ? null : runAddress(step.reuse.runId);
      const log = runId === undefined ? null : logsAddress(runId, { q: step.unitId });
      const forecast = runId === undefined ? step.forecast : undefined;
      return <ListItem key={step.stepKey} data-step-key={step.stepKey} data-state={step.state} data-forecast={forecast?.state} variant="card" density="normal">
        <Stack grid gap={2}>
          <InlineGroup flush>
            <Text emphasis breakAll>{labels.get(step.stepKey)}</Text>
            <Badge variant={skipped ? 'outline' : forecast?.state === 'reuse' ? 'code' : stateFacet[step.state]}>{t(forecast !== undefined ? `fillSteps.forecast.${forecast.state}` : skipped ? 'fillSteps.skipped' : `fillSteps.state.${step.state}`)}</Badge>
            {step.outcome === null ? null : <Badge variant={outcomeFacet[step.outcome]}>{t(`fillSteps.outcome.${step.outcome}`)}</Badge>}
          </InlineGroup>
          {forecast === undefined || forecast.state === 'reuse' ? null : <Paragraph small tone="muted">{forecast.cause}</Paragraph>}
          {executor === null ? null : <Paragraph small tone="muted"><Text breakAll>{[executor, step.model].filter(Boolean).join(t('common.separator'))}</Text></Paragraph>}
          {step.state === 'running' ? <Progress thin value={null} max={1} aria-label={t('fillSteps.state.running')} /> : null}
          {step.dependsOn.length === 0 ? null : <Paragraph small><Text breakAll>
            {t(waitingOn.length > 0 ? 'fillSteps.waitsFor' : 'fillSteps.dependsOn', { steps: names(waitingOn.length > 0 ? waitingOn : step.dependsOn) })}
          </Text></Paragraph>}
          {step.wait === null || (step.state === 'waiting' && step.dependsOn.length > 0 && step.wait.reason === 'Waiting for prerequisite steps to settle.')
            ? null : <Paragraph small tone="muted"><Text breakAll>{step.wait.reason}</Text></Paragraph>}
          {step.addedCheck === null ? null : <Stack grid gap={1}>
            <Paragraph small><Text emphasis>{t('fillSteps.addedCheck')}</Text>{t('common.separator')}<Text breakAll>{step.addedCheck.reason}</Text></Paragraph>
            {step.addedCheck.bySteps.length === 0 ? null : <Paragraph small><Text breakAll>{t('fillSteps.requestedBy', { steps: names(step.addedCheck.bySteps) })}</Text></Paragraph>}
            {step.attempt === 0 ? null : <Paragraph small><Text tabular>{t('fillSteps.attempt', { attempt: step.attempt, limit: step.attemptLimit })}</Text></Paragraph>}
          </Stack>}
          {step.checkResult === undefined ? null : <Paragraph small><Text breakAll>
            {step.checkResult.scope === undefined ? null : t('fillSteps.checkedScope', { scope: step.checkResult.scope })}
            {step.checkResult.scope === undefined || step.checkResult.reason === undefined ? null : t('common.separator')}
            {step.checkResult.reason}
          </Text></Paragraph>}
          {step.reuse === null || sourceRun === null ? null : <Paragraph small>
            <Text emphasis>{t('fillSteps.reused')}</Text>{t('common.separator')}
            <TextLink href={navigation.base + sourceRun} {...follow(navigation.open, sourceRun)}><Text breakAll>{step.reuse.runId}</Text></TextLink>
            {t('common.separator')}{t('fillSteps.generation', { generation: step.reuse.generation })}
            {step.reuse.outcome === step.outcome ? null : <>{t('common.separator')}{t(`fillSteps.outcome.${step.reuse.outcome}`)}</>}
          </Paragraph>}
          {step.stopRepeatReason === undefined ? null : <Paragraph small><Text breakAll>
            <Text emphasis>{t('fillSteps.repeatStopped')}</Text>{t('common.separator')}{step.stopRepeatReason}
          </Text></Paragraph>}
          {step.state !== 'settled' && step.attemptReason !== null ? <Paragraph small tone="muted"><Text breakAll>{step.attemptReason}</Text></Paragraph> : null}
          {questions.length === 0 ? null : <Stack grid gap={1}>
            {step.outcome === null ? <Text small emphasis>{t('fillSteps.outcome.question')}</Text> : null}
            <FillStepQuestions questions={questions} navigation={navigation} />
          </Stack>}
          {step.failure === undefined ? null : <Stack grid gap={1}>
            <Paragraph small><Text breakAll>{step.failure.reason}</Text></Paragraph>
            <Disclosure>
              <DisclosureSummary small>{t('knowledge.fillRun.technical')}</DisclosureSummary>
              <TechnicalText>{step.failure.details}</TechnicalText>
              {log === null ? null : <TextLink href={navigation.base + log} {...follow(navigation.open, log)}>{t('knowledge.fillRun.logRow')}</TextLink>}
            </Disclosure>
          </Stack>}
          {step.state === 'settled' || step.changes.availability !== 'unavailable'
            ? <FillStepChanges changes={step.changes} navigation={navigation} runId={runId} step={step.stepKey} /> : null}
          {step.submissionHistory === undefined ? null : <Disclosure data-testid="fill-step-submissions">
            <DisclosureSummary small>{t('fillSteps.submissions.title')}</DisclosureSummary>
            <PlainList flush space={{ top: 2 }}>
              {step.submissionHistory.map(item => <ListItem small key={JSON.stringify([item.generation, item.confirmationOrder, item.list, item.index])}>
                <Text>{item.factId}</Text>
                {' '}{t(`fillSteps.submissions.${item.status}`)}
              </ListItem>)}
            </PlainList>
          </Disclosure>}
        </Stack>
      </ListItem>;
    })}
  </PlainList>;
}
