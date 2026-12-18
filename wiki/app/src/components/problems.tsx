/**
 * The Problems page (decision 0036, section 7; the old portal's page): the open findings the server computes from the
 * graph and the fill, grouped by rule, each saying what it needs, where it stands and — opened — its sentence, its
 * evidence and the actions the retained routes offer: «Не проблема», «Создать задачу», and — for the question an agent
 * asked — the answer itself, written through the one authored path so the row closes and «Ждёт вас» falls by one
 * (ALX-3472). The server sends a sentence code and its values, and the page says it in the reader's language
 * (madarch-64o5.92); every action is a kit Button (madarch-64o5.93). The sidebar's «Ждёт вас» count reads the same
 * listing's open total.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { Skeleton } from './ui/skeleton.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { InlineCode } from './ui/inline-content.js';
import { SegmentedChoice } from './ui/segmented-choice.js';
import { Textarea } from './ui/textarea.js';
import { FieldLabel, ListItem, Paragraph, PlainList, Stack, Text, TextLink } from './ui/typography.js';
import {
  dismissProblem, isOffline, isPublicationPending, makeProblemTask, readProblems,
  useScopedChange, useCommandRead, writeAuthored,
  type Problem, type ProblemCategory, type ProblemLink, type ProblemSummary,
} from './command.js';
import { postQuery } from '../client.js';
import { offlineWords } from './command.js';
import type { SectionContext } from './types.js';

const message = (failure: unknown): string | null => isOffline(failure) || isPublicationPending(failure) ? null : failure instanceof Error ? failure.message : String(failure);

/** A place or entity the wiki can open; a source file's `/src` address is not a page of the new app, so its label stands. */
function Place({ link, base, open }: { readonly link: ProblemLink; readonly base: string; readonly open: (path: string) => void }): ReactElement {
  const address = link.href !== null && (/^\/e\/[^/:]+\/[^/]+$/u.test(link.href) || link.href.startsWith('/p/')) ? link.href : null;
  return address === null ? <InlineCode>{link.label}</InlineCode> : (
    <TextLink href={base + address} onClick={(event) => { event.preventDefault(); open(address); }}>{link.label}</TextLink>
  );
}

/**
 * One problem's sentence, in the reader's language, from the code the server sent and its values (madarch-64o5.92). A
 * code a locale lacks is said with the locale's own fallback, never as a key: the app's tests read both catalogues.
 */
function sentenceOf(problem: Problem, say: (key: string, values: Record<string, string | number>) => string): string {
  return say(`loop.problemText.${problem.text.code}`, problem.text.args ?? {});
}

/**
 * The question this row waits on an answer for (ALX-3472): the person writes the answer here and the row closes, because
 * the answer is the field the listing reads it by. The write is the one authored path a person's edit takes everywhere —
 * the question's own revision is read first, so a page left open never overwrites another person's answer — and the
 * listing is read again after it, so «Ждёт вас» falls by one at once.
 */
function AnswerForm({ problem, base, refresh }: {
  readonly problem: Problem & { readonly answer: { readonly kind: string; readonly uid: string } };
  readonly base: string;
  readonly refresh: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const save = (): void => {
    if (busy || text.trim() === '') return;
    setBusy(true);
    setError(null);
    postQuery<{ entity: { revision?: string } | null }>(base, `query QuestionRevision($id: ID!) { entity(id: $id) { revision } }`, { id: problem.answer.uid }).then(
      async (answer) => {
        if (answer.offline === true) { setBusy(false); setError(offlineWords()); return; }
        const revision = answer.data?.entity?.revision;
        if (revision == null || answer.errors.length > 0) { setBusy(false); setError(answer.errors[0]?.message ?? t('loop.answerMissing')); return; }
        try {
          await writeAuthored(base, problem.answer.kind, { method: 'PATCH', uid: problem.answer.uid, revision, values: { answer: text.trim() } });
          setBusy(false);
          setDone(t('loop.problemAnswered'));
          setText('');
          refresh();
        } catch (failure) {
          setBusy(false);
          setError(isOffline(failure) ? offlineWords() : failure instanceof Error ? failure.message : String(failure));
        }
      },
      (failure: unknown) => { setBusy(false); setError(isOffline(failure) ? offlineWords() : failure instanceof Error ? failure.message : String(failure)); },
    );
  };
  return (
    <Stack space={{ top: 2 }} data-testid="problem-answer">
      <FieldLabel block small htmlFor={`answer-${problem.id}`}>{t('loop.answerPrompt')}
        <Textarea id={`answer-${problem.id}`} space={{ top: 1 }} rows={2} value={text} disabled={busy} onInput={(event) => setText(event.currentTarget.value)} data-testid="problem-answer-text" />
      </FieldLabel>
      <Stack row gap={2} space={{ top: 1 }}>
        <Button size="default" data-testid="problem-answer-save" disabled={busy || text.trim() === ''}
          disabledReason={busy ? t('common.actionInProgress') : t('loop.answerEmpty')} onClick={save}>{t(busy ? 'loop.answerSaving' : 'loop.answerSave')}</Button>
        {done === null ? null : <Text small muted data-testid="problem-answer-done">{done}</Text>}
        {error === null ? null : <Text small role="alert" data-testid="problem-answer-error">{error}</Text>}
      </Stack>
    </Stack>
  );
}

/** One problem: what it is and where in its summary; opened, its sentence, evidence and the two actions. */
function ProblemRow({ problem, base, open, refresh, say }: {
  readonly problem: Problem;
  readonly base: string;
  readonly open: (path: string) => void;
  readonly refresh: () => void;
  readonly say: (key: string, values: Record<string, string | number>) => string;
}): ReactElement {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [working, setWorking] = useState<'dismiss' | 'task' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const act = (): void => {
    setWorking('dismiss');
    setError(null);
    dismissProblem(base, problem.id, reason).then(
      () => { setWorking(null); setAsking(false); setDone(t('loop.problemDismissed')); refresh(); },
      (failure: unknown) => { setWorking(null); setError(message(failure)); },
    );
  };
  // A problem that already has its task opens it: the page never writes a second one (madarch-64o5.104).
  const task = (): void => {
    if (problem.task !== undefined && problem.task.href !== null) {
      open(problem.task.href);
      return;
    }
    setWorking('task');
    setError(null);
    makeProblemTask(base, problem.id).then(
      (answer) => {
        setWorking(null);
        if (answer.state === 'existing' && answer.task.href !== null) { open(answer.task.href); return; }
        setDone(t('loop.problemTaskCreated', { title: answer.task.label }));
        // The row now links to the task: the listing is read again so the page says «есть задача» at once.
        refresh();
      },
      (failure: unknown) => { setWorking(null); setError(message(failure)); },
    );
  };
  const sentence = problem.sentence ?? problem.statement;
  const isEvidence = problem.rule === 'evidence-applicability';
  const evidenceKindKey = problem.text.code === 'evidenceStale' ? 'stale' : 'unavailable';
  const kindBadge = isEvidence
    ? t(`loop.evidenceKind.${evidenceKindKey}`)
    : t(`loop.sonar.${problem.sonar}`, { defaultValue: problem.sonar });
  const needsBadge = isEvidence
    ? t(`loop.needsEvidence.${evidenceKindKey}`)
    : t(`loop.needsRule.${problem.rule}`, { defaultValue: t(`loop.needs.${problem.section}`) });
  return (
    <Disclosure data-testid="problem-row" data-kind={problem.kind} data-rule={problem.rule}>
      <DisclosureSummary row align="center" spacious gapX={3} gapY={1} data-testid="problem-summary">
        <Text emphasis data-testid="problem-rule">{t(`loop.rule.${problem.rule}`, { defaultValue: t(`loop.problem.${problem.kind}`, { defaultValue: problem.kind }) })}</Text>
        <Badge variant="outline" data-testid="problem-sonar">{kindBadge}</Badge>
        <Badge variant={problem.severity === 'blocker' || problem.severity === 'critical' ? 'solid' : 'outline'} data-testid="problem-severity">{t(`loop.severity.${problem.severity}`, { defaultValue: problem.severity })}</Badge>
        <Badge variant="outline" data-testid="problem-needs">{needsBadge}</Badge>
        <InlineCode data-testid="problem-summary-place">{problem.place.label}</InlineCode>
      </DisclosureSummary>
      <Stack padding={{ bottom: 3 }}>
        <Paragraph small data-testid="problem-place">
          {t('loop.problemPlace')} <Place link={problem.place} base={base} open={open} />
          {problem.entity === null ? null : <>{t('common.separator')}{t('loop.problemEntity')} <Place link={problem.entity} base={base} open={open} /></>}
        </Paragraph>
        {sentence === null ? null : <Paragraph tone="secondary" space={{ top: 1.5 }} data-testid="problem-sentence">{t('common.quoted', { text: sentence })}</Paragraph>}
        <Paragraph small space={{ top: 1 }} data-testid="problem-text">{sentenceOf(problem, say)}</Paragraph>
        {problem.evidence.length === 0 ? null : (
          <Paragraph small tone="muted" space={{ top: 1 }} data-testid="problem-evidence">
            {t('loop.problemEvidence')} {problem.evidence.map((link, at) => <Text key={`${String(at)}:${link.label}`}>{at > 0 ? ' → ' : ''}<Place link={link} base={base} open={open} /></Text>)}
          </Paragraph>
        )}
        {problem.answer === undefined ? null : <AnswerForm problem={problem as Problem & { readonly answer: { readonly kind: string; readonly uid: string } }} base={base} refresh={refresh} />}
        {problem.task === undefined ? null : (
          <Paragraph small space={{ top: 1 }} data-testid="problem-task">
            {t('loop.problemHasTask')} <Place link={problem.task} base={base} open={open} />
          </Paragraph>
        )}
        <Paragraph small tone="muted" space={{ top: 1 }}>
          <InlineCode>{problem.file}{problem.line === null ? '' : `:${problem.line}`}</InlineCode>
          {problem.by === null || problem.at === null ? null : <Text>{t('common.separator')}{t('loop.by', { name: problem.by.name, email: problem.by.email })}</Text>}
        </Paragraph>
        <Stack row wrap align="center" gap={2} space={{ top: 2 }}>
          <Button size="default" disabled={working !== null} disabledReason={t('common.actionInProgress')} onClick={() => setAsking((held) => !held)} data-testid="problem-not-a-problem">{t('loop.problemNotAProblem')}</Button>
          <Button size="default" disabled={working !== null} disabledReason={t('common.actionInProgress')} onClick={task} data-testid="problem-create-task">{problem.task === undefined ? t('loop.problemCreateTask') : t('loop.problemOpenTask')}</Button>
          {done === null ? null : <Text small muted data-testid="problem-done">{done}</Text>}
          {error === null ? null : <Text small role="alert" data-testid="problem-action-error">{error}</Text>}
        </Stack>
        {asking ? (
          <Stack space={{ top: 2 }} data-testid="problem-dismiss">
            <FieldLabel block small>{t('loop.problemDismissPrompt')}
              <Textarea space={{ top: 1 }} rows={2} value={reason} onInput={(event) => setReason(event.currentTarget.value)} data-testid="problem-dismiss-reason" />
            </FieldLabel>
            <Stack row gap={2} space={{ top: 1 }}>
              <Button size="default" data-testid="problem-dismiss-confirm" disabled={working !== null || reason.trim() === ''} disabledReason={working !== null ? t('common.actionInProgress') : t('loop.explainDismissal')} onClick={act}>{t('loop.problemDismissConfirm')}</Button>
              <Button size="default" onClick={() => setAsking(false)}>{t('loop.cancel')}</Button>
            </Stack>
          </Stack>
        ) : null}
      </Stack>
    </Disclosure>
  );
}

/** The Problems page. */
const PROBLEMS_PAGE_SIZE = 50;

type EvidenceKindFilter = 'all' | 'unavailable' | 'stale';

interface GroupState {
  readonly revision: string | null;
  readonly problems: readonly Problem[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly error: string | null;
}

function breakdownTextOf(
  category: ProblemCategory,
  t: (key: string, values?: Record<string, string | number>) => string,
): string | null {
  const breakdown = category.breakdown;
  if (breakdown === undefined) return null;
  if (breakdown.unavailable > 0 && breakdown.stale > 0) {
    return t('loop.evidenceBreakdown', { unavailable: breakdown.unavailable, stale: breakdown.stale });
  }
  if (breakdown.unavailable > 0) {
    return t('loop.evidenceBreakdownUnavailable', { unavailable: breakdown.unavailable });
  }
  if (breakdown.stale > 0) {
    return t('loop.evidenceBreakdownStale', { stale: breakdown.stale });
  }
  return null;
}

/** The Problems page. */
export function ProblemsSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t, i18n } = useTranslation();
  const language = context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en';
  const read = useCommandRead<ProblemSummary>('problems-summary', (signal) => readProblems(context.base, signal));
  useScopedChange(context.base, read.reload, 'catalogue', 'fact');
  const [section, setSection] = useState<string>('all');
  const [openRules, setOpenRules] = useState<ReadonlySet<string>>(() => new Set());
  const [evidenceKind, setEvidenceKind] = useState<EvidenceKindFilter>('all');
  const [groups, setGroups] = useState<Readonly<Record<string, GroupState>>>({});
  const controllers = useRef<Map<string, AbortController>>(new Map());
  const summary = read.data;
  const summaryRevision = summary?.revision ?? null;
  const say = (key: string, values: Record<string, string | number>): string => t(key, { ...values, defaultValue: '' });
  const filters = [
    { value: 'all', label: t('loop.problemFilterAll'), testId: 'problems-filter-all' },
    { value: 'code', label: t('loop.sectionCode'), testId: 'problems-filter-code' },
    { value: 'documents', label: t('loop.sectionDocuments'), testId: 'problems-filter-documents' },
    { value: 'wiki', label: t('loop.sectionWiki'), testId: 'problems-filter-wiki' },
  ];
  const selected = section === 'all' ? undefined : section;
  const categories = (summary?.categories ?? []).filter((category) => category.open > 0 && (selected === undefined || category.section === selected));

  const abortGroup = useCallback((rule: string): void => {
    const active = controllers.current.get(rule);
    if (active !== undefined) {
      active.abort();
      controllers.current.delete(rule);
    }
  }, []);

  const loadGroup = useCallback((
    rule: string,
    options: { readonly offset: number; readonly append: boolean; readonly expectedRevision?: string | null; readonly kindFilter?: EvidenceKindFilter },
  ): void => {
    abortGroup(rule);
    const controller = new AbortController();
    controllers.current.set(rule, controller);
    const activeKind = rule === 'evidence-applicability' ? (options.kindFilter ?? evidenceKind) : 'all';
    setGroups((held) => {
      const prev = held[rule];
      return {
        ...held,
        [rule]: {
          revision: prev?.revision ?? null,
          problems: options.append && prev !== undefined ? prev.problems : [],
          total: prev?.total ?? 0,
          hasMore: prev?.hasMore ?? false,
          loading: true,
          error: null,
        },
      };
    });
    readProblems(context.base, {
      rule,
      offset: options.offset,
      limit: PROBLEMS_PAGE_SIZE,
      ...(selected === undefined ? {} : { section: selected }),
      ...(activeKind === 'all' ? {} : { kind: activeKind }),
    }, controller.signal).then(
      (page) => {
        if (controller.signal.aborted) return;
        controllers.current.delete(rule);
        // Never mix rows of different revisions inside one group: if the revision moved between pages, reset to offset 0 and reload summary.
        if (options.append && options.expectedRevision != null && page.revision !== options.expectedRevision) {
          read.reload();
          loadGroup(rule, { offset: 0, append: false, kindFilter: activeKind });
          return;
        }
        if (summaryRevision !== null && page.revision !== summaryRevision) {
          read.reload();
        }
        setGroups((held) => {
          const prev = held[rule];
          const nextProblems = options.append && prev !== undefined && prev.revision === page.revision
            ? [...prev.problems, ...page.problems]
            : page.problems;
          return {
            ...held,
            [rule]: {
              revision: page.revision,
              problems: nextProblems,
              total: page.total,
              hasMore: page.hasMore,
              loading: false,
              error: null,
            },
          };
        });
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        controllers.current.delete(rule);
        setGroups((held) => {
          const prev = held[rule];
          return {
            ...held,
            [rule]: {
              revision: prev?.revision ?? null,
              problems: prev?.problems ?? [],
              total: prev?.total ?? 0,
              hasMore: prev?.hasMore ?? false,
              loading: false,
              error: message(failure),
            },
          };
        });
      },
    );
  }, [abortGroup, context.base, evidenceKind, read, selected, summaryRevision]);

  // Abort any in-flight group page reads on unmount.
  useEffect(() => () => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
  }, []);

  // When summary revision or section filter changes, refresh ONLY currently open groups from offset 0.
  useEffect(() => {
    if (summaryRevision === null || openRules.size === 0) return;
    for (const rule of openRules) {
      loadGroup(rule, { offset: 0, append: false });
    }
  }, [summaryRevision, selected]);

  const refreshRuleAndSummary = useCallback((rule: string): void => {
    read.reload();
    if (openRules.has(rule)) {
      loadGroup(rule, { offset: 0, append: false });
    }
  }, [loadGroup, openRules, read]);

  return (
    <Stack grid gap={4} data-testid="problems-page">
      <Paragraph tone="secondary" data-testid="problems-intro">{t('loop.problemsIntro')}</Paragraph>
      {read.error === null ? null : <Alert variant="problem" data-testid="problems-error"><AlertDescription>{read.error}</AlertDescription></Alert>}
      {summary?.notes.map((note) => <Alert key={note.message} data-testid="problems-note"><AlertDescription>{note.textKey === undefined ? note.message : t(`loop.problemNote.${note.textKey}`, { ...(note.textArgs ?? {}), defaultValue: note.message })}</AlertDescription></Alert>)}
      {summary === null && read.error === null ? <Skeleton shape="panel" role="status" aria-label={t('common.loading')} /> : null}
      <Stack data-testid="problems-filters">
        <SegmentedChoice label={t('loop.problemFilterLabel')} testId="problems-filters-segments" value={section} options={filters.map((filter) => ({ value: filter.value, label: filter.label, testId: filter.testId }))} onChange={setSection} />
      </Stack>
      {summary === null ? null : <Paragraph tone="secondary" data-testid="problems-total">{t('loop.problemCount', { count: summary.open, total: summary.open + summary.closed })}</Paragraph>}
      {summary !== null && read.busy ? <Paragraph small tone="muted" role="status" data-testid="problems-updating">{t('loop.problemsUpdating')}</Paragraph> : null}
      {summary === null ? null : categories.length === 0 ? <Paragraph tone="muted" data-testid="problems-empty">{t('loop.noProblems')}</Paragraph> : (
        <Card>
          <CardHeader><CardTitle>{t('loop.problemsTitle')}</CardTitle></CardHeader>
          <CardContent>
            <PlainList flush grid gap={0}>
              {categories.map((category) => {
                const meaning = t(`loop.ruleMeaning.${category.rule}`, { defaultValue: '' });
                const isOpen = openRules.has(category.rule);
                const group = groups[category.rule];
                const visibleRows = isOpen && group !== undefined ? group.problems : [];
                const totalRows = group !== undefined && !group.loading && group.error === null ? group.total : category.open;
                const breakdownText = breakdownTextOf(category, t);
                const needsLabel = t(`loop.needsRule.${category.rule}`, { defaultValue: t(`loop.needs.${category.section}`) });
                return (
                  <ListItem key={category.rule} variant="divided" density="normal">
                    <Disclosure
                      open={isOpen}
                      onToggle={(event) => {
                        const nextOpen = event.currentTarget.open;
                        setOpenRules((held) => {
                          if (held.has(category.rule) === nextOpen) return held;
                          const copy = new Set(held);
                          if (nextOpen) copy.add(category.rule);
                          else copy.delete(category.rule);
                          return copy;
                        });
                        if (nextOpen) {
                          loadGroup(category.rule, { offset: 0, append: false });
                        } else {
                          abortGroup(category.rule);
                        }
                      }}
                      data-testid="problem-category"
                      data-rule={category.rule}
                    >
                      <DisclosureSummary row align="center" gapX={3} gapY={1}>
                        <Text emphasis>{t(`loop.rule.${category.rule}`, { defaultValue: category.label?.[language] ?? category.rule })}</Text>
                        <Badge variant={category.severity === 'blocker' || category.severity === 'critical' ? 'attention' : 'key'} data-testid="problem-category-severity">{t(`loop.severity.${category.severity}`, { defaultValue: category.severity })}</Badge>
                        <Text secondary data-testid="problem-category-needs">{needsLabel}</Text>
                        {breakdownText === null ? null : <Text small muted data-testid="problem-category-breakdown">{breakdownText}</Text>}
                        <Text pushed emphasis data-testid="problem-category-count">{category.open}</Text>
                      </DisclosureSummary>
                      {!isOpen ? null : (
                        <>
                          {meaning === '' ? null : <Paragraph small tone="secondary" space={{ top: 1, bottom: 2 }} data-testid="problem-category-meaning">{meaning}</Paragraph>}
                          {category.rule === 'evidence-applicability' && category.breakdown !== undefined && category.breakdown.unavailable > 0 && category.breakdown.stale > 0 ? (
                            <Stack space={{ bottom: 2 }} data-testid="problem-category-evidence-filter">
                              <SegmentedChoice
                                label={t('loop.evidenceFilter.label')}
                                testId="problem-category-evidence-segments"
                                value={evidenceKind}
                                options={[
                                  { value: 'all', label: t('loop.evidenceFilter.all'), testId: 'evidence-filter-all' },
                                  { value: 'unavailable', label: t('loop.evidenceFilter.unavailable'), testId: 'evidence-filter-unavailable' },
                                  { value: 'stale', label: t('loop.evidenceFilter.stale'), testId: 'evidence-filter-stale' },
                                ]}
                                onChange={(next) => {
                                  const nextKind = next as EvidenceKindFilter;
                                  setEvidenceKind(nextKind);
                                  loadGroup(category.rule, { offset: 0, append: false, kindFilter: nextKind });
                                }}
                              />
                            </Stack>
                          ) : null}
                          {group?.error ? <Alert variant="problem" data-testid="problem-category-error"><AlertDescription>{group.error}</AlertDescription></Alert> : null}
                          {group?.loading && visibleRows.length === 0 ? <Skeleton shape="panel" role="status" aria-label={t('common.loading')} /> : null}
                          <PlainList flush>
                            {visibleRows.map((problem) => (
                              <ProblemRow key={problem.id} problem={problem} base={context.base} open={context.open} refresh={() => refreshRuleAndSummary(category.rule)} say={say} />
                            ))}
                          </PlainList>
                          {group !== undefined && group.hasMore ? (
                            <Stack row wrap align="center" gap={2} space={{ top: 2, bottom: 2 }} data-testid="problem-category-pagination">
                              <Text small muted data-testid="problem-category-shown">{t('loop.problemPageShown', { shown: visibleRows.length, count: totalRows })}</Text>
                              <Button
                                size="default"
                                disabled={group.loading}
                                disabledReason={t('common.actionInProgress')}
                                data-testid="problem-category-more"
                                onClick={() => loadGroup(category.rule, { offset: visibleRows.length, append: true, expectedRevision: group.revision })}
                              >
                                {t('loop.problemPageNext')}
                              </Button>
                            </Stack>
                          ) : null}
                        </>
                      )}
                    </Disclosure>
                  </ListItem>
                );
              })}
            </PlainList>
          </CardContent>
        </Card>
      )}
      {summary !== null && summary.dismissed > 0 ? <Paragraph small tone="muted" data-testid="problems-dismissed">{t('loop.problemDismissedCount', { count: summary.dismissed })}</Paragraph> : null}
    </Stack>
  );
}
