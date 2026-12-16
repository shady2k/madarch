import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { entityAddress, entityJournalAddress } from '../address.js';
import { follow } from './relations.js';
import type { SectionContext } from './types.js';
import { Badge } from './ui/badge.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { InlineGroup, ListItem, Metadata, OrderedList, PageSection, Paragraph, PlainList, SectionTitle, SmallTitle, Stack, Text, TextLink } from './ui/typography.js';

interface Entry {
  readonly position: number;
  readonly kind: 'plan-step' | 'tool-call';
  readonly state: string | null;
  readonly tool: string | null;
  readonly label: string | null;
  readonly path: string | null;
}

interface Attempt {
  readonly id: string;
  readonly unit: string;
  readonly number: number;
  readonly dropped: number;
  readonly entries: readonly Entry[];
  readonly changes: readonly {
    readonly id: string;
    readonly field: string;
    readonly relation: string | null;
    readonly language: string | null;
    readonly operation: 'ASSERT' | 'RETRACT';
    readonly before: string | null;
    readonly after: string | null;
  }[];
}

interface Journal {
  readonly runs: readonly string[];
  readonly selectedRun: string | null;
  readonly attempts: readonly Attempt[];
  readonly questions: readonly {
    readonly id: string;
    readonly kind: string;
    readonly text: string;
    readonly response: string | null;
    readonly answerAuthor: { readonly label: string } | null;
    /** Whether an agent asked it through `open_question`: its words are labelled as the agent's (ALX-3472). */
    readonly askedByAgent: boolean;
  }[];
}

const planLabels: Readonly<Record<string, string>> = {
  'Read graph': 'journal.readGraph',
  'Check evidence': 'journal.checkEvidence',
  'Submit facts': 'journal.submitFacts',
};

export function AgentJournalSection({ context, entity }: {
  readonly context: SectionContext;
  readonly entity: { readonly kind: string; readonly id: string } | undefined;
}): ReactElement {
  const { t } = useTranslation();
  const journal = context.data as Journal | null | undefined;
  if (journal == null) return <Paragraph role="status" tone="muted">{t('journal.pageUnavailable')}</Paragraph>;
  const runLink = (label: string, run: string | undefined, current: boolean) => {
    if (entity === undefined) return null;
    const href = context.base + entityJournalAddress(entity.kind, entity.id, run);
    return <ListItem key={run ?? 'default'}><TextLink href={href} aria-current={current ? 'page' : undefined} {...follow(context.open, href)}>{label}</TextLink></ListItem>;
  };
  return (
    <Stack layout="page" data-testid="agent-journal">
      <PageSection>
        <SectionTitle>{t('journal.title')}</SectionTitle>
        {entity !== undefined && journal.runs.length > 0 && (
          <Disclosure data-journal="picker">
            <DisclosureSummary data-journal="summary">
              {t('journal.run')} <Metadata>{journal.selectedRun || t('journal.noSelection')}</Metadata>
            </DisclosureSummary>
            <PlainList data-journal="choices">
              {runLink(t('journal.latest'), undefined, context.variables['run'] === undefined)}
              {journal.runs.map(run => runLink(run, run, context.variables['run'] === run))}
            </PlainList>
          </Disclosure>
        )}
        {journal.attempts.length === 0 ? (
          <Paragraph>{t(journal.selectedRun === null ? 'journal.noFacts' : 'journal.noRunFacts')}</Paragraph>
        ) : (
          <Stack layout="page">{journal.attempts.map(attempt => <AttemptView key={attempt.id} attempt={attempt} />)}</Stack>
        )}
      </PageSection>
      <PageSection data-testid="journal-questions">
        <SectionTitle>{t('journal.questions')}</SectionTitle>
        {journal.questions.length === 0 ? <Paragraph>{t('journal.noQuestions')}</Paragraph> : (
          <PlainList data-journal="questions">
            {journal.questions.map(question => {
              const href = context.base + entityAddress(question.kind, question.id);
              return (
                <ListItem key={question.id} data-journal="question-card">
                  <InlineGroup>
                    <TextLink href={href} {...follow(context.open, href)}>{question.text}</TextLink>
                    <Badge variant={question.response === null ? 'key' : 'code'}>{t(question.response === null ? 'journal.open' : 'journal.answered')}</Badge>
                    {question.askedByAgent ? <Metadata data-journal="agent-question">{t('journal.agentWords')}</Metadata> : null}
                  </InlineGroup>
                  {question.response === null ? null : <Paragraph data-journal="response">{question.response}</Paragraph>}
                  {question.answerAuthor === null ? null : <Metadata>{t('journal.answerBy', { author: question.answerAuthor.label })}</Metadata>}
                </ListItem>
              );
            })}
          </PlainList>
        )}
      </PageSection>
    </Stack>
  );
}

function AttemptView({ attempt }: { readonly attempt: Attempt }): ReactElement {
  const { t } = useTranslation();
  const plan = attempt.entries.filter(entry => entry.kind === 'plan-step');
  const calls: Entry[][] = [];
  let previous: Entry[] | undefined;
  for (const entry of attempt.entries) {
    if (entry.kind === 'plan-step') {
      previous = undefined;
      continue;
    }
    if (previous !== undefined && previous[0]?.tool === entry.tool) previous.push(entry);
    else {
      previous = [entry];
      calls.push(previous);
    }
  }
  const state = (entry: Entry) => entry.state == null ? null : <Badge>{t(`journal.state.${entry.state}`, { defaultValue: entry.state })}</Badge>;
  const callBody = (entry: Entry) => (
    <InlineGroup data-journal="call">
      <Text data-journal="tool">{entry.tool ?? t('journal.unknownTool')}</Text>
      {state(entry)}
      {entry.path !== null ? <Text data-journal="path">{entry.path}</Text>
        : entry.tool === 'read_file' && entry.state === 'completed' ? <Metadata>{t('journal.pathUnavailable')}</Metadata> : null}
    </InlineGroup>
  );
  return (
    <Stack layout="text" data-journal="attempt">
      <SmallTitle>{attempt.number === 0 ? attempt.unit : t('journal.attempt', { unit: attempt.unit, number: attempt.number })}</SmallTitle>
      {attempt.dropped > 0 && <Paragraph role="status">{t('journal.dropped', { count: attempt.dropped })}</Paragraph>}
      {plan.length > 0 && (
        <PageSection>
          <SmallTitle>{t('journal.plan')}</SmallTitle>
          <OrderedList>
            {plan.map(entry => (
              <ListItem key={entry.position}>
                <InlineGroup>{t(planLabels[entry.label ?? ''] ?? 'journal.noDescription')}{state(entry)}</InlineGroup>
              </ListItem>
            ))}
          </OrderedList>
        </PageSection>
      )}
      {calls.length > 0 && (
        <PageSection>
          <SmallTitle>{t('journal.calls')}</SmallTitle>
          <PlainList data-journal="calls">
            {calls.map(group => {
              const first = group[0]!;
              return (
                <ListItem key={first.position} data-journal="call-card">
                  {group.length === 1 ? callBody(first) : (
                    <Disclosure>
                      <DisclosureSummary data-journal="summary">{t('journal.group', { tool: first.tool ?? t('journal.unknownTool'), count: group.length })}</DisclosureSummary>
                      <PlainList data-journal="group">
                        {group.map(entry => <ListItem key={entry.position}>{callBody(entry)}</ListItem>)}
                      </PlainList>
                    </Disclosure>
                  )}
                </ListItem>
              );
            })}
          </PlainList>
        </PageSection>
      )}
      {attempt.changes.length > 0 && (
        <PageSection>
          <SmallTitle>{t('journal.changes')}</SmallTitle>
          <Table density="compact" layout="fixed" data-journal="changes">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('journal.field')}</TableHead>
                <TableHead scope="col">{t('journal.before')}</TableHead>
                <TableHead scope="col">{t('journal.after')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {attempt.changes.map(change => (
                <TableRow key={change.id}>
                  <TableCell data-journal="field">
                    {change.relation !== null && <Text>{change.relation} · </Text>}
                    {change.field === '$exists' ? t(change.relation === null ? 'journal.existence' : 'journal.relationExists') : change.field}
                    {change.language && <Metadata> {change.language}</Metadata>}
                  </TableCell>
                  <TableCell data-journal="value">{change.before ?? '—'}</TableCell>
                  <TableCell data-journal="value">{change.operation === 'RETRACT' ? t('journal.retracted') : change.after ?? '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </PageSection>
      )}
    </Stack>
  );
}
