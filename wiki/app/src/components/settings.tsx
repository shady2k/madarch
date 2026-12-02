
/**
 * The product settings page (the old portal's «Настройки продукта»): the agent that writes the pages, the model and
 * reasoning level it reports, the model roles, the language of the pages, and the reader's own role on this machine.
 * Every read and write goes through the retained settings routes; the page names no kind and no model.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnection } from '../connection.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { ConfirmationPanel } from './ui/confirmation-panel.js';
import { InlineCode } from './ui/inline-content.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { DefinitionList, DefinitionTerm, DefinitionValue, FieldLabel, InlineGroup, ListItem, Paragraph, PlainList, SmallTitle, Stack, Text } from './ui/typography.js';
import { Input } from './ui/input.js';
import { SegmentedChoice } from './ui/segmented-choice.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import {
  chooseAgent, chooseModelRole, isOffline, peekGraphVerdicts, readAgentChoices, readAgents, graphVerdictRows, readProductSettings, readReaderSettings,
  previewReset, rewritePages, runGraphVerdicts, saveGraphVerdictBudgets, saveProductSettings, saveReaderRole, saveReaderIsolation, startFresh,
  useChangeStream, useCommandRead,
  type AgentChoice, type AgentChoicesAnswer, type AgentsAnswer, type GraphVerdictsAnswer, type ProductSettingsAnswer, type ReaderSettingsAnswer, type ResolvedModelRole, type ResetPlanAnswer,
} from './command.js';
import { agentAuthSignal, agentNote } from './agent-words.js';
import type { SectionContext } from './types.js';

const SETTINGS_CONTROLS = {
  language: "settings-language",
  reader: "settings-reader",
} as const;

const message = (failure: unknown): string | null => isOffline(failure) ? null : failure instanceof Error ? failure.message : String(failure);

/** One card of the page. */
function Section({ id, title, intro, children }: { readonly id: string; readonly title: string; readonly intro?: string; readonly children: ReactNode }): ReactElement {
  return (
    <Card data-testid={`settings-${id}`}>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent>
        {intro === undefined ? null : <Paragraph className="mt-0 text-secondary">{intro}</Paragraph>}
        {children}
      </CardContent>
    </Card>
  );
}

/** One model or reasoning choice the agent reports. */
function ChoiceSelect({ id, label, choice, value, disabledReason, onChange }: {
  readonly id: string;
  readonly label: string;
  readonly choice: AgentChoice;
  readonly value: string | undefined;
  readonly disabledReason: string | null;
  readonly onChange: (value: string | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  const picked = choice.values.find((entry) => entry.value === (value ?? choice.current));
  return (
    <Stack className="mb-3 last:mb-0">
      <FieldLabel className="mb-1 block text-small font-medium">{label}
        <ChoiceMenu
          label={label}
          testId={id}
          value={value ?? ''}
          disabledReason={disabledReason}
          onChange={(next) => onChange(next === '' ? null : next)}
          options={[{ value: '', label: choice.current === null ? t('settings.model.agentsOwn') : t('settings.model.agentsOwnNamed', { name: choice.values.find((entry) => entry.value === choice.current)?.name ?? choice.current }) }, ...choice.values.map((entry) => ({ value: entry.value, label: entry.name }))]}
        />
      </FieldLabel>
      {picked?.description === undefined ? null : <Paragraph className="m-0 text-small text-muted">{picked.description}</Paragraph>}
    </Stack>
  );
}

/** One role's pair, and the agent's own model and reasoning for an assigned role. */
function RoleRow({ role, settings, base, names, options, disabled, assign, reload }: {
  readonly role: ResolvedModelRole;
  readonly settings: ProductSettingsAnswer;
  readonly base: string;
  readonly names: Readonly<Record<string, string>>;
  readonly options: readonly { readonly id: string; readonly name: string }[];
  readonly disabled: boolean;
  readonly assign: (role: string, agent: string | null) => void;
  readonly reload: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const connection = useConnection();
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const choiceDisabledReason = connection.offline ? t('connection.actionsDisabled')
    : working || disabled ? t('common.actionInProgress')
    : settings.busy ? t('settings.fillInProgress') : null;
  const assigned = role.role !== 'writing' && role.source === 'assigned' && role.pair !== null;
  const agent = assigned ? role.pair!.agent : '';
  const choices = useCommandRead<AgentChoicesAnswer>(`settings-role-choices:${role.role}:${agent}`, (signal) => readAgentChoices(base, agent, signal), assigned && agent !== '');
  const pairLabel = role.pair === null ? t('settings.roles.unassigned') : `${names[role.pair.agent] ?? role.pair.agent} · ${role.pair.model ?? t('settings.roles.agentsOwn')}`;
  const save = (change: { model?: string | null; reasoning?: string | null }): void => {
    if (connection.offline) return;
    setWorking(true);
    setError(null);
    chooseModelRole(base, role.role, agent, change).then(() => { setWorking(false); reload(); }, (failure: unknown) => { setWorking(false); setError(message(failure)); });
  };
  return (
    <ListItem className="rounded-lg border border-line p-3" data-testid={`settings-role-${role.role}`} data-source={role.source}>
      <Stack className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Text className="font-medium">{t(`settings.roles.${role.role}`, { defaultValue: role.role })}</Text>
        <Text className="text-small text-secondary" data-testid={`settings-role-pair-${role.role}`}>{pairLabel}</Text>
      </Stack>
      {role.source === 'fallback' && role.fallbackFrom !== undefined ? <Paragraph className="mb-0 mt-1 text-small text-muted" data-testid={`settings-role-fallback-${role.role}`}>{t('settings.roles.fallback', { role: t(`settings.roles.${role.fallbackFrom}`) })}</Paragraph> : null}
      {role.source === 'none' ? <Paragraph className="mb-0 mt-1 text-small text-muted" data-testid={`settings-role-none-${role.role}`}>{t('settings.roles.noDefault')}</Paragraph> : null}
      {assigned && choices.data !== null ? (
        <Stack className="mt-3" data-testid={`settings-role-choices-${role.role}`}>
          {choices.data.choices.model === null ? null : <ChoiceSelect id={`settings-role-model-${role.role}`} label={t('settings.model.model')} choice={choices.data.choices.model} value={role.pair?.model} disabledReason={choiceDisabledReason} onChange={(value) => save({ model: value })} />}
          {choices.data.choices.reasoning === null ? null : <ChoiceSelect id={`settings-role-reasoning-${role.role}`} label={t('settings.model.reasoning')} choice={choices.data.choices.reasoning} value={role.pair?.reasoning} disabledReason={choiceDisabledReason} onChange={(value) => save({ reasoning: value })} />}
        </Stack>
      ) : null}
      {role.role === 'writing' ? null : (
        <Stack className="mt-2">
          <FieldLabel className="mb-1 block text-small font-medium">{t('settings.roles.assign', { role: t(`settings.roles.${role.role}`) })}
            <ChoiceMenu
              label={t('settings.roles.assign', { role: t(`settings.roles.${role.role}`) })}
              testId={`settings-role-select-${role.role}`}
              value={assigned ? role.pair!.agent : ''}
              disabledReason={choiceDisabledReason}
              onChange={(next) => assign(role.role, next === '' ? null : next)}
              options={[{ value: '', label: settings.roles.defaultPair === null ? t('settings.roles.unassigned') : t('settings.roles.useDefault', { role: t('settings.roles.writing') }) }, ...options.map((option) => ({ value: option.id, label: option.name }))]}
            />
          </FieldLabel>
        </Stack>
      )}
      {error === null ? null : <Paragraph className="mb-0 mt-2 text-small" role="alert" data-testid={`settings-role-error-${role.role}`}>{error}</Paragraph>}
    </ListItem>
  );
}


/** The graph verdicts (madarch-mwhd.1): the saved report, the rows a person still has to look at, and the two budgets. */
function VerdictsSection({ base, disabledReason, busy }: { readonly base: string; readonly disabledReason: string | null; readonly busy: boolean }): ReactElement {
  const { t } = useTranslation();
  const [view, setView] = useState<GraphVerdictsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState('');
  const [calls, setCalls] = useState('');
  const [round, setRound] = useState(0);
  // The saved report says how many rows are not valid; one bounded page of them is read at a time.
  useEffect(() => {
    const controller = new AbortController();
    setWorking(true);
    setError(null);
    peekGraphVerdicts(base, controller.signal)
      .then(async (answer) => {
        const page = answer.report === undefined ? null : await graphVerdictRows(base, { offset, limit: 100 }, controller.signal);
        if (controller.signal.aborted) return;
        setView(page === null ? answer : { ...answer, rows: page.rows, total: page.total, offset: page.offset, limit: page.limit });
        setItems(String(answer.budgets.itemsPerRun));
        setCalls(String(answer.budgets.modelCallsPerRun));
        setWorking(false);
      }, (failure: unknown) => {
        if (controller.signal.aborted) return;
        setWorking(false);
        setError(message(failure));
      });
    return () => controller.abort();
  }, [base, offset, round]);
  const save = (): void => {
    const perRun = Number(items);
    const modelCalls = Number(calls);
    if (items.trim() === '' || calls.trim() === '' || !Number.isInteger(perRun) || !Number.isInteger(modelCalls) || perRun < 0 || modelCalls < 0) {
      setError(t('settings.verdicts.whole'));
      return;
    }
    setWorking(true);
    setError(null);
    saveGraphVerdictBudgets(base, perRun, modelCalls).then(() => { setWorking(false); setRound(round + 1); }, (failure: unknown) => { setWorking(false); setError(message(failure)); });
  };
  const run = (): void => {
    setWorking(true);
    setError(null);
    runGraphVerdicts(base, { offset: 0, limit: 100 }).then((answer) => {
      setView({ ...answer, rows: answer.rows, total: answer.total, offset: answer.offset, limit: answer.limit });
      setOffset(0);
      setWorking(false);
    }, (failure: unknown) => { setWorking(false); setError(message(failure)); });
  };
  const pagedReason = working ? t('common.actionInProgress') : busy ? t('settings.fillInProgress') : null;
  const actionReason = disabledReason ?? pagedReason;
  const report = view?.report;
  const rows = view?.rows ?? [];
  return (
    <Section id="verdicts" title={t('settings.verdicts.title')} intro={t('settings.verdicts.intro')}>
      {view === null && error === null ? <Paragraph data-testid="settings-verdicts-loading">{t('knowledge.loading')}</Paragraph> : null}
      {view !== null && report === undefined ? <Paragraph data-testid="settings-verdicts-empty">{t('settings.verdicts.empty')}</Paragraph> : null}
      {report === undefined ? null : (
        <Stack>
          <DefinitionList columns data-testid="settings-verdicts-totals">
            <DefinitionTerm>{t('settings.verdicts.items')}</DefinitionTerm><DefinitionValue data-testid="settings-verdicts-total">{report.totals.items}</DefinitionValue>
            <DefinitionTerm>{t('settings.verdicts.valid')}</DefinitionTerm><DefinitionValue data-testid="settings-verdicts-valid">{report.totals.valid}</DefinitionValue>
            <DefinitionTerm>{t('settings.verdicts.invalid')}</DefinitionTerm><DefinitionValue data-testid="settings-verdicts-invalid">{report.totals.invalid}</DefinitionValue>
            <DefinitionTerm>{t('settings.verdicts.unreviewed')}</DefinitionTerm><DefinitionValue data-testid="settings-verdicts-unreviewed">{report.totals.unreviewed}</DefinitionValue>
          </DefinitionList>
          <Paragraph data-testid="settings-verdicts-meta">{t('settings.verdicts.meta', { at: report.generatedAt, version: report.validatorVersion, file: view?.file ?? '' })}</Paragraph>
          {report.totals.unreviewed === 0 ? null : <Paragraph data-testid="settings-verdicts-note">{t('settings.verdicts.unreviewedNote')}</Paragraph>}
          {report.reasons.length === 0 ? null : (
            <Table data-testid="settings-verdicts-reasons">
              <TableHeader><TableRow><TableHead align="left">{t('settings.verdicts.reason')}</TableHead><TableHead align="right">{t('settings.verdicts.count')}</TableHead></TableRow></TableHeader>
              <TableBody>{report.reasons.map((one) => <TableRow key={one.reason}><TableCell>{one.reason}</TableCell><TableCell align="right">{one.count}</TableCell></TableRow>)}</TableBody>
            </Table>
          )}
          <Table data-testid="settings-verdicts-kinds">
            <TableHeader><TableRow><TableHead align="left">{t('settings.verdicts.kind')}</TableHead><TableHead align="right">{t('settings.verdicts.valid')}</TableHead><TableHead align="right">{t('settings.verdicts.invalid')}</TableHead><TableHead align="right">{t('settings.verdicts.unreviewed')}</TableHead></TableRow></TableHeader>
            <TableBody>
              {report.byKind.map((kind) => (
                <TableRow key={`${kind.role}:${kind.kind}`} data-testid="settings-verdicts-kind">
                  <TableCell><InlineCode>{kind.role}:{kind.kind}</InlineCode></TableCell><TableCell align="right">{kind.valid}</TableCell><TableCell align="right">{kind.invalid}</TableCell><TableCell align="right">{kind.unreviewed}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {rows.length === 0 ? null : (
            <Table data-testid="settings-verdicts-rows">
              <TableHeader><TableRow><TableHead align="left">{t('settings.verdicts.item')}</TableHead><TableHead align="left">{t('settings.verdicts.verdict')}</TableHead><TableHead align="left">{t('settings.verdicts.reason')}</TableHead></TableRow></TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={`${row.role}:${row.id}`} data-testid="settings-verdicts-row">
                    <TableCell><InlineCode>{row.role}:{row.kind}</InlineCode> {row.label}</TableCell><TableCell>{row.verdict}</TableCell><TableCell>{row.reason}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {view === null || view.limit === 0 || view.total <= view.limit ? null : (
            <Stack>
              <Text data-testid="settings-verdicts-range">{t('settings.verdicts.range', { from: String(view.offset + 1), to: String(Math.min(view.offset + view.limit, view.total)), total: String(view.total) })}</Text>
              <Button variant="default" size="default" disabled={pagedReason !== null || view.offset === 0} disabledReason={pagedReason ?? t('common.firstPage')} onClick={() => setOffset(Math.max(0, view.offset - view.limit))} data-testid="settings-verdicts-previous">{t('settings.verdicts.previous')}</Button>
              <Button variant="default" size="default" disabled={pagedReason !== null || view.offset + view.limit >= view.total} disabledReason={pagedReason ?? t('common.lastPage')} onClick={() => setOffset(view.offset + view.limit)} data-testid="settings-verdicts-next">{t('settings.verdicts.next')}</Button>
            </Stack>
          )}
        </Stack>
      )}
      <Stack data-testid="settings-verdicts-budgets">
        <FieldLabel>{t('settings.verdicts.itemsPerRun')}
          <Input type="number" min={0} step={1} value={items} disabled={working || busy} onInput={(event) => setItems(event.currentTarget.value)} data-testid="settings-verdict-items-per-run" />
        </FieldLabel>
        <FieldLabel>{t('settings.verdicts.modelCallsPerRun')}
          <Input type="number" min={0} step={1} value={calls} disabled={working || busy} onInput={(event) => setCalls(event.currentTarget.value)} data-testid="settings-verdict-model-calls" />
        </FieldLabel>
        <Button variant="default" size="default" disabled={actionReason !== null} disabledReason={actionReason ?? ''} onClick={save} data-testid="settings-verdicts-save">{t('settings.verdicts.save')}</Button>
        <Button variant="default" size="default" disabled={actionReason !== null} disabledReason={actionReason ?? ''} onClick={run} data-testid="settings-verdicts-run">{working ? t('settings.verdicts.running') : t('settings.verdicts.run')}</Button>
        <Paragraph data-testid="settings-verdicts-note">{t('settings.verdicts.note')}</Paragraph>
      </Stack>
      {error === null ? null : <Paragraph role="alert" data-testid="settings-verdicts-error">{error}</Paragraph>}
    </Section>
  );
}

/** What the agent may spend on one page: the bounds it runs under, and the one bound a person sets. */
function BoundsSection({ base, settings, disabledReason, busy, reload }: { readonly base: string; readonly settings: ProductSettingsAnswer; readonly disabledReason: string | null; readonly busy: boolean; readonly reload: () => void }): ReactElement {
  const { t } = useTranslation();
  const [editorial, setEditorial] = useState(String(settings.bounds.editorialRequestsPerPage));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actionReason = disabledReason ?? (working ? t('common.actionInProgress') : busy ? t('settings.fillInProgress') : null);
  useEffect(() => { setEditorial(String(settings.bounds.editorialRequestsPerPage)); }, [settings.bounds.editorialRequestsPerPage]);
  const save = (): void => {
    const value = Number(editorial);
    if (!Number.isInteger(value) || value < 0 || value > 12) { setError(t('settings.bounds.invalid')); return; }
    setWorking(true);
    setError(null);
    saveProductSettings(base, { editorialRequestsPerPage: value }).then(() => { setWorking(false); reload(); }, (failure: unknown) => { setWorking(false); setError(message(failure)); });
  };
  return (
    <Section id="bounds" title={t('settings.bounds.title')} intro={t('settings.bounds.intro')}>
      <DefinitionList columns>
        <DefinitionTerm>{t('settings.bounds.turns')}</DefinitionTerm><DefinitionValue data-testid="bound-turns">{settings.bounds.turns}</DefinitionValue>
        <DefinitionTerm>{t('settings.bounds.minutes')}</DefinitionTerm><DefinitionValue data-testid="bound-minutes">{settings.bounds.minutes}</DefinitionValue>
        <DefinitionTerm>{t('settings.bounds.calls')}</DefinitionTerm><DefinitionValue data-testid="bound-calls">{settings.bounds.toolCalls}</DefinitionValue>
        <DefinitionTerm>{t('settings.bounds.attempts')}</DefinitionTerm><DefinitionValue data-testid="bound-attempts">{settings.bounds.writeAttempts}</DefinitionValue>
        <DefinitionTerm>{t('settings.bounds.domains')}</DefinitionTerm><DefinitionValue data-testid="bound-domains">{settings.bounds.maxDomains}</DefinitionValue>
        <DefinitionTerm>{t('settings.bounds.editorial')}</DefinitionTerm><DefinitionValue data-testid="bound-editorial">{settings.bounds.editorialRequestsPerPage}</DefinitionValue>
      </DefinitionList>
      <Paragraph>{t('settings.bounds.editorialNote')}</Paragraph>
      <Stack>
        <FieldLabel>{t('settings.bounds.editorial')}
          <Input type="number" min={0} max={12} step={1} value={editorial} disabled={actionReason !== null} onInput={(event) => setEditorial(event.currentTarget.value)} data-testid="bound-editorial-input" />
        </FieldLabel>
        <Button variant="default" size="default" disabled={actionReason !== null} disabledReason={actionReason ?? ''} onClick={save} data-testid="bound-editorial-save">{t('settings.bounds.save')}</Button>
      </Stack>
      {error === null ? null : <Paragraph role="alert" data-testid="bound-error">{error}</Paragraph>}
    </Section>
  );
}

/** Where this product lives on this machine, and that nothing here pushes. */
function PlacesSection({ settings }: { readonly settings: ProductSettingsAnswer }): ReactElement {
  const { t } = useTranslation();
  return (
    <Section id="places" title={t('settings.places.title')} intro={t('settings.places.intro')}>
      <DefinitionList columns>
        <DefinitionTerm>{t('settings.places.folder')}</DefinitionTerm><DefinitionValue><InlineCode data-testid="places-folder">{settings.folder}</InlineCode></DefinitionValue>
        <DefinitionTerm>{t('settings.places.store')}</DefinitionTerm><DefinitionValue><InlineCode data-testid="places-store">{settings.store}</InlineCode></DefinitionValue>
      </DefinitionList>
      <Paragraph data-testid="places-push">{t('settings.places.noPush')}</Paragraph>
    </Section>
  );
}


/** One of the two dangerous actions, with the question that comes before it: what goes, what stays, and that it is local. */
function DangerAction({ kind, base, settings, disabledReason, onDone }: {
  readonly kind: 'rewrite' | 'fresh';
  readonly base: string;
  readonly settings: ProductSettingsAnswer;
  readonly disabledReason: string | null;
  readonly onDone: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [plan, setPlan] = useState<ResetPlanAnswer | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = kind === 'fresh' ? t('settings.danger.fresh.title') : t('settings.danger.rewrite.title');
  useEffect(() => {
    if (!asking) return;
    const preview = new AbortController();
    void previewReset(base, preview.signal).then((answer) => {
      if (!preview.signal.aborted) setPlan(answer);
    }, (failure: unknown) => {
      if (!preview.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    });
    return () => preview.abort();
  }, [asking, base]);
  const open = (): void => {
    setPlan(null);
    setError(null);
    setAsking(true);
  };
  const start = (): void => {
    if (plan === null || disabledReason !== null || working) return;
    setWorking(true);
    setError(null);
    const work = kind === 'rewrite' ? rewritePages(base) : startFresh(base, plan);
    work.then(() => { setWorking(false); setAsking(false); onDone(); }, (failure: unknown) => { setWorking(false); setError(message(failure)); });
  };
  return (
    <Stack data-testid={`danger-${kind}`}>
      <SmallTitle>{title}</SmallTitle>
      <Paragraph>{kind === 'fresh' ? t('settings.danger.fresh.what') : t('settings.danger.rewrite.what')}</Paragraph>
      <Paragraph>{t('settings.danger.local', { folder: settings.folder })}</Paragraph>
      <Button variant="default" size="default" disabled={disabledReason !== null || working} disabledReason={disabledReason ?? t('common.actionInProgress')} onClick={asking ? () => setAsking(false) : open} data-testid={`danger-${kind}-open`}>{title}</Button>
      {kind === 'rewrite' && settings.chosenAgent === null ? <Paragraph data-testid="danger-rewrite-needs-agent">{t('settings.danger.rewrite.needsAgent')}</Paragraph> : null}
      {asking ? (
        <ConfirmationPanel aria-label={title} data-testid="danger-dialog" data-kind={kind}>
          {plan === null ? error === null && <Paragraph role="status">{t('knowledge.loading')}</Paragraph> : (
            <>
              <Paragraph>{t('settings.danger.willDo')}</Paragraph>
              <PlainList>
                <ListItem data-testid="danger-pages">{plan.agentPages.length === 0 ? t('knowledge.reset.noPages') : t('knowledge.reset.pages', { count: plan.agentPages.length, list: plan.agentPages.join(', ') })}</ListItem>
                {kind === 'fresh' ? (
                  <>
                    <ListItem>{t('settings.danger.fresh.graph', { store: settings.store })}</ListItem>
                    <ListItem data-testid="danger-questions">{t('knowledge.reset.questions', { count: plan.unansweredQuestions.length })}</ListItem>
                    <ListItem data-testid="danger-answers">{t('knowledge.reset.answers', { count: plan.keptAnswers.length })}</ListItem>
                  </>
                ) : null}
                <ListItem>{kind === 'fresh' ? t('settings.danger.fresh.fill') : t('settings.danger.rewrite.fill')}</ListItem>
              </PlainList>
              {plan.keptPages.length > 0 ? <Paragraph>{t('knowledge.reset.keptPages', { list: plan.keptPages.join(', ') })}</Paragraph> : null}
              <Paragraph>{t('settings.danger.keeps')}</Paragraph>
              <Paragraph>{t('settings.danger.nothingSent')}</Paragraph>
            </>
          )}
          <Stack>
            <Button variant="default" size="default" onClick={() => setAsking(false)} disabled={working} disabledReason={t('common.actionInProgress')} data-testid="danger-cancel">{t('knowledge.reset.cancel')}</Button>
            {plan === null ? null : <Button variant="default" size="default" onClick={start} disabled={working || disabledReason !== null} disabledReason={disabledReason ?? t('common.actionInProgress')} data-testid="danger-confirm">{kind === 'fresh' ? t('settings.danger.fresh.confirm') : t('settings.danger.rewrite.confirm')}</Button>}
          </Stack>
          {error === null ? null : <Paragraph role="alert" data-testid="danger-error">{error}</Paragraph>}
        </ConfirmationPanel>
      ) : null}
    </Stack>
  );
}

/** The two actions that remove what the agent wrote, each with the question that comes first. */
function DangerSection({ base, settings, disabledReason, open, reload }: { readonly base: string; readonly settings: ProductSettingsAnswer; readonly disabledReason: string | null; readonly open: (path: string) => void; readonly reload: () => void }): ReactElement {
  const { t } = useTranslation();
  const rewriteReason = disabledReason ?? (settings.chosenAgent === null ? t('settings.danger.rewrite.needsAgent') : null);
  const done = (): void => { open('/'); reload(); };
  return (
    <Section id="danger" title={t('settings.danger.title')} intro={t('settings.danger.intro')}>
      <DangerAction kind="rewrite" base={base} settings={settings} disabledReason={rewriteReason} onDone={done} />
      <DangerAction kind="fresh" base={base} settings={settings} disabledReason={disabledReason} onDone={done} />
      <Paragraph data-testid="danger-agent-edits">{t('settings.danger.agentEdits')}</Paragraph>
    </Section>
  );
}

/** The settings page. */
export function SettingsSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const connection = useConnection();
  const base = context.base;
  const settings = useCommandRead<ProductSettingsAnswer>('product-settings', (signal) => readProductSettings(base, signal));
  const agents = useCommandRead<AgentsAnswer>('agents', (signal) => readAgents(base, signal));
  const reader = useCommandRead<ReaderSettingsAnswer>('reader-settings', (signal) => readReaderSettings(base, signal));
  useChangeStream(base, () => { settings.reload(); agents.reload(); reader.reload(); });
  const [round, setRound] = useState(0);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The optional pause after a spend, as typed: `null` until the person edits the number the product holds; an empty
  // field is the pause switched off (owner's decision, 2026-11-30).
  const [pause, setPause] = useState<string | null>(null);
  const data = settings.data;
  const chosen = data?.chosenAgent ?? null;
  const choices = useCommandRead<AgentChoicesAnswer>(`settings-choices:${chosen?.id ?? ''}:${String(round)}`, (signal) => readAgentChoices(base, chosen!.id, signal, round > 0), chosen !== null);
  const saveSettings = (change: { language?: string; model?: string | null; reasoning?: string | null; pauseAfterTokens?: number | null }): void => {
    if (connection.offline) return;
    setWorking('settings');
    setError(null);
    saveProductSettings(base, change).then(() => { setWorking(null); settings.reload(); choices.reload(); }, (failure: unknown) => { setWorking(null); setError(message(failure)); });
  };
  const choose = (agent: string | null): void => {
    if (connection.offline) return;
    setWorking('agent');
    setError(null);
    chooseAgent(base, agent, true).then(() => { setWorking(null); settings.reload(); agents.reload(); choices.reload(); }, (failure: unknown) => { setWorking(null); setError(message(failure)); });
  };
  const assign = (role: string, agent: string | null): void => {
    if (connection.offline) return;
    setWorking(`role:${role}`);
    setError(null);
    chooseModelRole(base, role, agent, { install: true }).then(() => { setWorking(null); settings.reload(); }, (failure: unknown) => { setWorking(null); setError(message(failure)); });
  };
  const saveReader = (role: string): void => {
    if (connection.offline) return;
    setWorking('reader');
    setError(null);
    saveReaderRole(base, role).then(() => { setWorking(null); reader.reload(); context.onRole?.(role); }, (failure: unknown) => { setWorking(null); setError(message(failure)); });
  };
  const saveIsolation = (unconfined: boolean): void => {
    if (connection.offline) return;
    setWorking('isolation');
    setError(null);
    saveReaderIsolation(base, unconfined).then(() => { setWorking(null); reader.reload(); }, (failure: unknown) => { setWorking(null); setError(message(failure)); });
  };
  const pauseText = pause ?? (data?.pauseAfterTokens === null || data?.pauseAfterTokens === undefined ? '' : String(data.pauseAfterTokens));
  const pauseValue = pauseText.trim() === '' ? null : Number(pauseText);
  const pauseValid = pauseValue === null || (Number.isSafeInteger(pauseValue) && pauseValue > 0);
  const pauseSaved = data?.pauseAfterTokens ?? null;
  const namedAgents = Object.entries(data?.agentNames ?? {});
  const roleOptions = [
    ...namedAgents.map(([id, name]) => {
      const offered = agents.data?.agents.find((agent) => agent.id === id);
      return { id, name: offered === undefined || offered.installed ? name : t('settings.roles.installs', { agent: name }) };
    }),
    ...(agents.data?.agents ?? []).filter((agent) => !namedAgents.some(([id]) => id === agent.id)).map((agent) => ({
      id: agent.id,
      name: agent.installed ? agent.label : t('settings.roles.installs', { agent: agent.label }),
    })),
  ];
  const roles = data?.roles.roles ?? [];
  const allNames = Object.fromEntries([...namedAgents, ...(agents.data?.agents ?? []).map((agent) => [agent.id, agent.label] as const)]);

  const offlineReason = connection.offline ? t('connection.actionsDisabled') : null;
  const workingReason = offlineReason ?? (working !== null ? t('common.actionInProgress') : null);
  const fillBusyReason = workingReason ?? (data?.busy ? t('settings.fillInProgress') : null);

  if (settings.error !== null) return <Alert variant="problem" data-testid="settings-error"><AlertDescription>{settings.error}</AlertDescription></Alert>;
  if (data === null) return <Alert data-testid="settings-loading"><AlertDescription>{t('knowledge.loading')}</AlertDescription></Alert>;

  return (
    <Stack className="grid gap-5" data-testid="settings-page">
      <Paragraph className="m-0 text-secondary" data-testid="settings-intro">{t('settings.intro', { product: data.product.name })}</Paragraph>
      {data.own === true ? <Alert data-testid="settings-own"><AlertDescription>{t('settings.own')}</AlertDescription></Alert> : null}
      {error === null ? null : <Alert variant="problem" data-testid="settings-error-action"><AlertDescription>{error}</AlertDescription></Alert>}
      {data.busy ? <Paragraph className="m-0 text-small text-muted">{t('settings.busy')}</Paragraph> : null}

      <Section id="agent" title={t('settings.agent.title')} intro={t('settings.agent.intro')}>
        <PlainList className="m-0 grid list-none gap-2 p-0">
          {(agents.data?.agents ?? []).map((agent) => (
            <ListItem key={agent.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line p-3" data-testid={`settings-agent-${agent.id}`} data-chosen={chosen?.id === agent.id ? 'true' : 'false'}>
              <Text className="min-w-0 flex-1">
                <Text className="block font-medium">{agent.label}</Text>
                <Text className="block min-w-0 break-words text-small text-muted">
                  {agentNote(t, agent)}
                  {agent.auth === 'configured' ? ` ${t('knowledge.writer.authorized')}` : agent.auth === 'missing' ? ` ${t('knowledge.writer.notAuthorized', { agent: agent.label })}` : ` ${t('knowledge.writer.authorizationUnknown', { agent: agent.label })}`}
                  {agentAuthSignal(agent) === null ? null : (
                    <Text className="mt-1 block break-all font-mono text-muted" data-testid={`settings-agent-auth-signal-${agent.id}`} data-auth-signal={agent.auth}>{agentAuthSignal(agent)}</Text>
                  )}
                </Text>
              </Text>
              {chosen?.id === agent.id ? <Badge variant="solid" data-testid="settings-agent-chosen">{t('settings.agent.chosen')}</Badge> : (
                <Button variant="default" size="default" disabled={fillBusyReason !== null} disabledReason={fillBusyReason ?? ''} onClick={() => choose(agent.id)} data-testid={`settings-agent-choose-${agent.id}`}>{agent.installed ? t('settings.agent.choose') : t('settings.agent.installAndChoose')}</Button>
              )}
            </ListItem>
          ))}
          {agents.data === null && agents.error === null ? <ListItem className="text-muted">{t('knowledge.loading')}</ListItem> : null}
        </PlainList>
        {agents.error === null ? null : <Paragraph className="mb-0 mt-3 text-small" role="alert">{agents.error}</Paragraph>}
        {chosen === null ? null : <Paragraph className="mb-0 mt-3"><Button variant="default" size="default" disabled={fillBusyReason !== null} disabledReason={fillBusyReason ?? ''} onClick={() => choose(null)} data-testid="settings-agent-none">{t('settings.agent.none')}</Button></Paragraph>}
      </Section>

      <Section id="model" title={t('settings.model.title')} intro={t('settings.model.intro')}>
        {chosen === null ? <Paragraph className="m-0 text-muted" data-testid="settings-model-none">{t('settings.model.noAgent')}</Paragraph> : null}
        {chosen !== null && choices.data === null && choices.error === null ? <Paragraph className="m-0 text-muted" data-testid="settings-model-asking">{t('settings.model.asking', { agent: chosen.label })}</Paragraph> : null}
        {choices.data !== null && choices.data.choices.model === null && choices.data.choices.reasoning === null ? <Paragraph className="m-0 text-muted" data-testid="settings-model-reports-none">{t('settings.model.reportsNone', { agent: chosen?.label ?? '' })}</Paragraph> : null}
        {choices.data?.choices.model == null ? null : <ChoiceSelect id="settings-model-select" label={t('settings.model.model')} choice={choices.data.choices.model} value={chosen?.model} disabledReason={fillBusyReason} onChange={(value) => saveSettings({ model: value })} />}
        {choices.data?.choices.reasoning == null ? null : <ChoiceSelect id="settings-reasoning-select" label={t('settings.model.reasoning')} choice={choices.data.choices.reasoning} value={chosen?.reasoning} disabledReason={fillBusyReason} onChange={(value) => saveSettings({ reasoning: value })} />}
        {choices.error === null ? null : (
          <Alert variant="problem" data-testid="settings-model-error">
            <AlertDescription>
              {t('settings.model.failed')}{t('common.labelSeparator')}{choices.error}
              <Paragraph className="mt-2"><Button variant="default" size="default" disabled={connection.offline} disabledReason={t('connection.actionsDisabled')} onClick={() => setRound(round + 1)}>{t('settings.model.retry')}</Button></Paragraph>
            </AlertDescription>
          </Alert>
        )}
        {choices.data === null ? null : <Paragraph className="mb-0 mt-3 text-small text-muted">{t('settings.model.note')}</Paragraph>}
      </Section>

      <Section id="roles" title={t('settings.roles.title')} intro={t('settings.roles.intro')}>
        <PlainList className="m-0 grid list-none gap-3 p-0">
          {roles.map((role) => (
            <RoleRow key={role.role} role={role} settings={data} base={base} names={allNames} options={roleOptions} disabled={working !== null} assign={assign} reload={settings.reload} />
          ))}
        </PlainList>
        <Paragraph className="mb-0 mt-3 text-small text-muted">{t('settings.roles.note')}</Paragraph>
      </Section>

      <VerdictsSection base={base} disabledReason={workingReason} busy={data.busy} />

      <Section id="language" title={t('settings.language.title')} intro={t('settings.language.intro')}>
        <SegmentedChoice
          label={t('settings.language.title')}
          testId={SETTINGS_CONTROLS.language}
          value={data.language}
          options={[
            { value: 'ru', label: t('navigation.russian'), testId: 'settings-language-ru' },
            { value: 'en', label: t('navigation.english'), testId: 'settings-language-en' },
          ]}
          disabled={connection.offline}
          onChange={(value) => saveSettings({ language: value })}
        />
        <Paragraph className="mb-0 mt-2 text-small text-muted">{t('settings.language.note')}</Paragraph>
      </Section>

      <Section id="fills" title={t('settings.fills.title')} intro={t('settings.fills.intro')}>
        <Stack className="flex flex-wrap items-end gap-3">
          <FieldLabel className="grid gap-1 text-small">{t('settings.fills.pauseAfterTokens')}
            <Input data-testid="settings-pause-tokens" type="number" min={1} step={1} value={pauseText} aria-invalid={!pauseValid} onInput={(event) => setPause(event.currentTarget.value)} />
          </FieldLabel>
          <Button variant="default" size="default" disabled={workingReason !== null || !pauseValid || pauseValue === pauseSaved} disabledReason={workingReason ?? t(pauseValid ? 'settings.noChanges' : 'settings.fills.pauseAfterTokensInvalid')} onClick={() => saveSettings({ pauseAfterTokens: pauseValue })} data-testid="settings-pause-tokens-save">{t('settings.fills.save')}</Button>
          <Button variant="outline" size="default" disabled={workingReason !== null || pauseSaved === null} disabledReason={workingReason ?? t('settings.noChanges')} onClick={() => { setPause(''); saveSettings({ pauseAfterTokens: null }); }} data-testid="settings-pause-tokens-off">{t('settings.fills.pauseOff')}</Button>
        </Stack>
        <Paragraph className="mb-0 mt-2 text-small text-muted" data-testid="settings-pause-tokens-note">{pauseValid ? t(pauseValue === null ? 'settings.fills.pauseAfterTokensNoteOff' : 'settings.fills.pauseAfterTokensNote', { tokens: pauseValue ?? 0 }) : t('settings.fills.pauseAfterTokensInvalid')}</Paragraph>
      </Section>

      <BoundsSection base={base} settings={data} disabledReason={workingReason} busy={data.busy} reload={settings.reload} />

      <PlacesSection settings={data} />

      <Section id="isolation" title={t('settings.isolation.title')} intro={t('settings.isolation.intro')}>
        {reader.data === null ? <Paragraph className="m-0 text-muted">{t('knowledge.loading')}</Paragraph> : (
          <Stack className="grid gap-2" data-testid="settings-isolation">
            {reader.data.pluginIsolation.capable ? <Paragraph className="m-0 text-small" data-testid="settings-isolation-capable">{t('settings.isolation.capable')}</Paragraph> : (
              <Paragraph className="m-0 text-small" data-testid="settings-isolation-reason">{t('settings.isolation.unavailable', { reason: reader.data.pluginIsolation.reason })}</Paragraph>
            )}
            {reader.data.pluginIsolation.capable ? null : (
              <>
                {reader.data.pluginsUnconfined === true ? <Paragraph className="m-0 text-small" data-testid="settings-isolation-allowed">{t('settings.isolation.allowed')}</Paragraph> : null}
                {reader.data.pluginsUnconfined === false ? <Paragraph className="m-0 text-small" data-testid="settings-isolation-denied">{t('settings.isolation.denied')}</Paragraph> : null}
                <InlineGroup>
                  {reader.data.pluginsUnconfined === true ? null : <Button variant="default" size="default" disabled={workingReason !== null} disabledReason={workingReason ?? ''} onClick={() => saveIsolation(true)} data-testid="settings-isolation-allow">{t('settings.isolation.allow')}</Button>}
                  {reader.data.pluginsUnconfined === false ? null : <Button variant="outline" size="default" disabled={workingReason !== null} disabledReason={workingReason ?? ''} onClick={() => saveIsolation(false)} data-testid="settings-isolation-deny">{t('settings.isolation.deny')}</Button>}
                </InlineGroup>
              </>
            )}
          </Stack>
        )}
        {reader.error === null ? null : <Paragraph className="mb-0 mt-2 text-small" role="alert">{reader.error}</Paragraph>}
      </Section>

      <Section id="reader" title={t('settings.reader.title')} intro={t('settings.reader.intro')}>
        {reader.data === null ? <Paragraph className="m-0 text-muted">{t('knowledge.loading')}</Paragraph> : (
          <SegmentedChoice
            label={t('settings.reader.title')}
            testId={SETTINGS_CONTROLS.reader}
            value={reader.data.role}
            options={reader.data.roles.map((role) => ({
              value: role,
              label: t(`knowledge.roles.names.${role}`, { defaultValue: role }),
              testId: `settings-reader-${role}`,
            }))}
            disabled={connection.offline}
            onChange={saveReader}
          />
        )}
        {reader.error === null ? null : <Paragraph className="mb-0 mt-2 text-small" role="alert">{reader.error}</Paragraph>}
      </Section>

      {data.own === true ? null : <DangerSection key={base} base={base} settings={data} disabledReason={fillBusyReason} open={context.open} reload={settings.reload} />}
    </Stack>
  );
}
