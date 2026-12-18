
/**
 * The preparation panel (the design change of madarch-64o5.71): the product and its repositories, the final set the server
 * plans, which fields each plugin fills and which the agent fills, who fills the set (the optional pause a fill takes is
 * the product's setting, named here and changed in Settings), and one final press. «Кто заполнит» shows every installed agent beside «Только плагины» as one choice
 * (madarch-64o5.90): the product's saved agent stands until the person picks another, else plugins-only, which plans the
 * deterministic part only and says which fields stay unfilled. The page is separate and full width on a phone; a wide
 * screen keeps it in a reading column.
 */
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { ChoiceCard } from './ui/choice-card.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { RadioGroup, RadioGroupItem } from './ui/radio-group.js';

import { Skeleton } from './ui/skeleton.js';
import { FieldLabel, InlineGroup, ListItem, Paragraph, PlainList, Stack, STACK_LAYOUT, Text, TextLink } from './ui/typography.js';
import { Input } from './ui/input.js';
import { useConnection } from '../connection.js';
import { agentAuthSignal, agentUsable } from './agent-words.js';
import {
  chooseAgent, CommandError, isOffline, readAgentChoices, readAgents, readFillPlan, readFillStatus, readProduct, readProductSettings, saveReaderIsolation, saveProductSettings, startFillSelection, useCommandRead, useScopedChange,
  type AgentChoicesAnswer, type AgentsAnswer, type ConfirmableFillPlanView, type FillPlanView, type FillPressSettings, type FillStatusAnswer, type ProductSettingsAnswer,
} from './command.js';
import { fieldLabel, filledBy, kindName, planKindOf } from './plan-words.js';
import { fillEstimate } from './prepare-estimate.js';
import { readBounds, retriesToSend } from './prepare-bounds.js';
import { FillSteps } from './fill-steps.js';
import { PluginNames } from './plugin-names.js';
import { catalogueSelectionAddress, PAGE_ADDRESSES, prepareAddress, runAddress } from '../address.js';
import type { SectionContext } from './types.js';

const PLUGINS_ONLY = 'plugins-only';
/**
 * How long the panel waits before it prepares a plan again after a bound changed (ALX-4105). The press is a form, and its
 * numeric fields are typed one digit at a time: one read after the person stops costs one preparation instead of one per
 * keystroke. Until the new plan is there, `confirmable` is undefined and the press is disabled with the loading reason, so
 * the wait never lets a press confirm a plan prepared for another press.
 */
const PRESS_READ_DELAY_MS = 250;
/** One answer of `/api/fill-plans` with the request body it answered, so a press can only confirm its own plan (ALX-4105). */
interface PlannedPlan {
  readonly plan: ConfirmableFillPlanView;
  readonly press: string;
}
export function PrepareSection({ context, inline = false }: { readonly context: SectionContext; readonly inline?: boolean }): ReactElement {
  const { t, i18n } = useTranslation();
  const descriptionId = useId();
  const connection = useConnection();
  const language = (context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en');
  const navigation = context.navigation;
  const base = context.base;
  const requested = (typeof context.variables['kinds'] === 'string' ? context.variables['kinds'] : '').split(',').filter((kind) => kind !== '').sort();
  const wizard = context.variables['wizard'] === '1';
  // «Кто заполнит» is one radio choice: an installed agent, or «Только плагины». Until the person picks, the product's
  // saved agent stands, else plugins-only: the agents are always visible, and no agent spend happens without a pick.
  const [picked, setPicked] = useState<string | null>(null);
  const lastVars = useRef(`${String(context.variables['kinds'] ?? '')}\u0000${String(context.variables['pluginsOnly'] ?? '')}`);
  // The model and reasoning level this run asks of its agent (madarch-64o5.90): `null` until the person picks one.
  const [model, setModel] = useState<string | null>(null);
  const [reasoning, setReasoning] = useState<string | null>(null);
  const [savedDefaults, setSavedDefaults] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [isolationSaving, setIsolationSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The press whose plan the server refused, when it moved while the person looked at it (ALX-4105).
  const [refused, setRefused] = useState<string | null>(null);
  const key = requested.join(',');
  const agents = useCommandRead<AgentsAnswer>('agents', (signal) => readAgents(base, signal));
  const savedWho = agents.data?.chosen?.id ?? null;
  const who = picked ?? (context.variables['pluginsOnly'] === '1' ? PLUGINS_ONLY : savedWho ?? PLUGINS_ONLY);
  const pluginsOnly = who === PLUGINS_ONLY;
  const agent = pluginsOnly ? null : who;
  const product = useCommandRead<{ readonly id: string; readonly name: string; readonly folder?: string }>('frame-identity', (signal) => readProduct(base, signal));
  const status = useCommandRead<FillStatusAnswer>('fill-status', (signal) => readFillStatus(base, signal));
  const settings = useCommandRead<ProductSettingsAnswer>('product-settings', (signal) => readProductSettings(base, signal));
  // A fill takes no cap of its own (owner's decision, 2026-11-30): the optional pause after a spend is the product's
  // setting, shown here as what it is. A person may name a limit for one press, and that press carries it (ALX-3946).
  const pauseAfter = settings.data?.pauseAfterTokens ?? null;
  // The two bounds this press names (ALX-3946): the token limit and the retries per unit generation. They stand as the
  // product remembers them from the last press, and an empty field is the engine's own bound.
  const [tokenCapText, setTokenCapText] = useState<string | null>(null);
  const [retriesText, setRetriesText] = useState<string | null>(null);
  const tokenCapShown = tokenCapText ?? (settings.data?.tokenCap == null ? '' : String(settings.data.tokenCap));
  const retriesShown = retriesText ?? (settings.data?.retries == null ? '' : String(settings.data.retries));
  const bounds = readBounds({ tokenCap: tokenCapShown, retries: retriesShown });
  const retries = retriesToSend(bounds.retries);
  // This machine's plugin isolation is the frame's one read of the settings (`context.machine`): the page never asks a
  // route of its own for it, and a saved choice asks the frame to read it again.
  const isolation = context.machine?.pluginIsolation ?? null;
  const unconfined = context.machine?.pluginsUnconfined ?? null;
  const isolationBlocked = context.machine === undefined || (isolation !== null && !isolation.capable && unconfined !== true);
  const pickedOffer = agents.data?.agents.find((offer) => offer.id === agent) ?? null;
  const usableAgent = pickedOffer !== null && agentUsable(pickedOffer);
  const readKey = `${key}:${String(pluginsOnly)}`;
  // A press that names no executor (ALX-4105): the panel asks for the plan of its kinds with it first, because that answer
  // says which kinds leave fields to an agent — and no executor changes that. Asking that question with an agent named
  // would fail on an agent that reports no model even where the kinds never use one, and would put an executor the person
  // never saw into the digest.
  const noExecutor: Omit<FillPressSettings, 'selected'> = { pluginsOnly, agent: null, model: null, reasoning: null };
  const kindsPressKey = JSON.stringify({ selected: requested, ...noExecutor });
  const kindsRead = useCommandRead<PlannedPlan>(`prepare-plan-kinds:${readKey}`, async (signal) => ({ ...(await readFillPlan(base, requested, signal, noExecutor)), press: kindsPressKey }), requested.length > 0);
  const kindsPlan = kindsRead.data !== null && kindsRead.data.press === kindsPressKey ? kindsRead.data.plan : undefined;
  const needsAgent = kindsPlan?.needsAgent ?? [];
  const requiresAgent = needsAgent.length > 0;
  // The executor and the bounds stand on the screen, and so in the press, only where a kind leaves a field to an agent.
  const sendsAgent = !pluginsOnly && requiresAgent;
  const choices = useCommandRead<AgentChoicesAnswer>(`prepare-choices:${agent ?? ''}`, (signal) => readAgentChoices(base, agent as string, signal), !pluginsOnly && requiresAgent && agent !== null && usableAgent);
  // A kept answer belongs to the agent it was asked of: while another agent's choices are read, the previous answer
  // must not be read as this agent's (madarch-64o5.90).
  const agentChoices = choices.data !== null && choices.data.agent.id === agent ? choices.data.choices : null;
  // The product's saved model stands for the agent it was chosen for; another agent starts from what it reports.
  const savedPair = settings.data?.chosenAgent != null && settings.data.chosenAgent.id === agent ? settings.data.chosenAgent : null;
  const modelChoice = agentChoices?.model ?? null;
  const reasoningChoice = agentChoices?.reasoning ?? null;
  const modelValue = model ?? savedPair?.model ?? modelChoice?.current ?? '';
  const reasoningValue = reasoning ?? savedPair?.reasoning ?? reasoningChoice?.current ?? '';
  // What this press names beside its kinds (ALX-4105): who runs it, the bounds it takes, and whether only plugins run. It is
  // exactly what the panel shows, because the plan's digest covers all of it and the run must be what the person saw.
  const press: Omit<FillPressSettings, 'selected'> = sendsAgent
    ? {
      pluginsOnly,
      agent,
      model: modelValue === '' ? null : modelValue,
      reasoning: reasoningValue === '' ? null : reasoningValue,
      tokenCap: bounds.tokenCap,
      ...(retries === undefined ? {} : { retries }),
    }
    : noExecutor;
  const pressKey = JSON.stringify({ selected: requested, ...press });
  // The pair the press sends is the one the agent reports, so the plan with an executor is asked for once those choices are
  // known: a press that named no model would be prepared a second time the moment they arrive. Should they fail, the plan is
  // read anyway and the server's own words about the missing model reach the person.
  const choicesSettled = !sendsAgent || agentChoices !== null || choices.error !== null;
  const pressRead = useCommandRead<PlannedPlan>(`prepare-plan-press:${readKey}`, async (signal) => ({ ...(await readFillPlan(base, requested, signal, press)), press: pressKey }), requested.length > 0 && sendsAgent && choicesSettled);
  // A press that names another executor or another bound confirms another plan: the plan is prepared again with it. Typing a
  // bound waits for the person to stop, so one press costs one read and not one per digit (ALX-4105).
  const read = sendsAgent ? pressRead : kindsRead;
  const lastRead = useRef({ readKey, sendsAgent, press: pressKey });
  useEffect(() => {
    const previous = lastRead.current;
    lastRead.current = { readKey, sendsAgent, press: pressKey };
    // A read of another key reads on its own: asking again would send the same request twice.
    if (previous.readKey !== readKey || previous.sendsAgent !== sendsAgent) {
      setRefused(null);
      return;
    }
    if (previous.press === pressKey) return;
    setRefused(null);
    const waiting = setTimeout(() => read.reload(), PRESS_READ_DELAY_MS);
    return () => clearTimeout(waiting);
  }, [readKey, sendsAgent, pressKey]);
  // What the page draws is the last plan it was given, and what a press may start is only the answer prepared for this very
  // press: an answer that belongs to an earlier press is drawn as it is and never confirmed (ALX-4105).
  // Background SSE updates keep status lightweight and never re-run POST /api/fill-plans on every fact/run notice; full
  // preparation runs on catalogue changes, user input changes, run completion, or FILL_PLAN_CHANGED on press.
  useScopedChange(base, () => {
    if (sendsAgent) kindsRead.reload();
    read.reload();
    product.reload();
    settings.reload();
    agents.reload();
  }, 'catalogue');
  useScopedChange(base, () => { status.reload(); }, 'run');
  const previousRunLive = useRef(false);
  const currentRunState = status.data?.fill.state;
  const currentRunLive = currentRunState === 'running' || currentRunState === 'queued' || currentRunState === 'paused' || currentRunState === 'cancelling';
  useEffect(() => {
    const wasLive = previousRunLive.current;
    previousRunLive.current = currentRunLive;
    if (wasLive && !currentRunLive && requested.length > 0) read.reload();
  }, [currentRunLive, status.data?.fill.runId]);
  const plan = pressRead.data?.plan ?? kindsRead.data?.plan;
  const confirmable = pressRead.data !== null && pressRead.data.press === pressKey ? pressRead.data.plan
    : kindsRead.data !== null && kindsRead.data.press === pressKey ? kindsRead.data.plan : undefined;
  const errors = plan?.errors ?? [];
  const skipped = (plan?.skipped ?? []).filter(skip => !skip.conditional);
  const runnable = (plan?.order.length ?? 0) > 0;
  // Run waits for what it sends: the product's saved pair (so a default never falls back to the adapter's own silently)
  // and the chosen agent's choices (so a pair is never carried from another agent). Plugins-only sends neither.
  const agentReady = !sendsAgent || (agent !== null && usableAgent && agentChoices !== null);
  const settingsReady = !sendsAgent || settings.data !== null;
  const offlineReason = connection.offline ? t('connection.actionsDisabled') : null;
  const settingsReason = !settingsReady ? settings.error ?? t('prepare.loadingSettings') : null;
  const agentReason = !agentReady
    ? !usableAgent ? t('prepare.chooseAvailableAgent') : choices.error ?? t('prepare.loadingAgentChoices')
    : null;
  const isolationReason = offlineReason ?? (isolationSaving ? t('common.saving') : null);
  // A bound the engine cannot take blocks the press and names the field, where the press is the agent's (ALX-3946).
  const boundsReason = !sendsAgent ? null : bounds.invalid === 'tokenCap' ? t('prepare.tokenCapInvalid') : bounds.invalid === 'retries' ? t('prepare.retriesInvalid') : null;
  const defaultsReason = offlineReason ?? (savedDefaults === 'saving' ? t('common.saving') : agentReason ?? settingsReason);
  const runDisabledReason = offlineReason
    ?? (busy ? t('common.actionInProgress') : null)
    ?? (read.busy || confirmable === undefined ? t('prepare.loadingPlan') : null)
    ?? (errors.length > 0 ? t('prepare.fixPlanErrors') : null)
    ?? (isolationBlocked ? t('prepare.isolationRequired') : null)
    ?? (!runnable ? t('prepare.nothingToRun') : null)
    ?? agentReason
    ?? settingsReason
    ?? boundsReason;

  // A link with another selection or mode, or the back button, starts the panel from that address again.
  useEffect(() => {
    const held = `${String(context.variables['kinds'] ?? '')}\u0000${String(context.variables['pluginsOnly'] ?? '')}`;
    if (held !== lastVars.current) {
      lastVars.current = held;
      setPicked(null);
    }
  }, [context.variables]);

  const sync = (only: boolean): void => {
    // The first-run wizard stands inside the home page: its toggles belong to the page, not to a preparation address.
    if (inline) return;
    const query = new URLSearchParams({ kinds: key });
    if (only) query.set('pluginsOnly', '1');
    try { window.history.replaceState({}, '', `${base}/p/prepare?${query.toString()}`); } catch { /* no history */ }
  };
  const choose = (next: string): void => {
    setPicked(next);
    // Another agent reports its own models, so a pair picked for one agent is not carried to another.
    setModel(null);
    setReasoning(null);
    setSavedDefaults('idle');
    sync(next === PLUGINS_ONLY);
  };
  // «Сохранить по умолчанию»: the picked agent becomes the product's, with the model and reasoning level beside it.
  const saveDefaults = (): void => {
    if (agent === null) return;
    setSavedDefaults('saving');
    setFailure(null);
    const remember = settings.data?.chosenAgent?.id === agent ? Promise.resolve() : chooseAgent(base, agent, true);
    remember.then(() => saveProductSettings(base, { model: modelValue === '' ? null : modelValue, reasoning: reasoningValue === '' ? null : reasoningValue }))
      .then(() => { setSavedDefaults('saved'); settings.reload(); }, (error: unknown) => { setSavedDefaults('failed'); setFailure(error instanceof Error ? error.message : String(error)); });
  };
  const saveIsolation = (choice: boolean): void => {
    if (connection.offline) return;
    setIsolationSaving(true);
    setFailure(null);
    saveReaderIsolation(base, choice).then(() => { setIsolationSaving(false); context.machine?.reload(); }, (error: unknown) => { setIsolationSaving(false); setFailure(isOffline(error) ? null : error instanceof Error ? error.message : String(error)); });
  };
  const run = (): void => {
    if (confirmable === undefined || runDisabledReason !== null) return;
    const attempted = pressKey;
    setBusy(true);
    setFailure(null);
    // What the press names becomes the product's bounds, so the next preparation starts from them (ALX-3946). A failed save
    // never stops the run: the bounds travel in the press body itself.
    const remembered = sendsAgent
      ? saveProductSettings(base, { tokenCap: bounds.tokenCap, retries: bounds.retries }).catch(() => undefined)
      : Promise.resolve();
    remembered.then(() => startFillSelection(base, { selected: requested, ...press, planDigest: confirmable.planDigest })).then(
      (answer) => { setBusy(false); context.open(runAddress(answer.runId)); },
      (error: unknown) => {
        setBusy(false);
        const code = error instanceof CommandError ? error.code : undefined;
        if (code === 'FILL_PLAN_CHANGED') {
          // The plan this press confirmed is not the plan the server would run: nothing started, the plan is prepared again
          // with this press, and the person confirms the refreshed one with one press of their own. The refusal belongs to
          // the press that was attempted: a person who changed a bound meanwhile confirms what is on the screen, and this
          // refusal never asks them to confirm a press it knows nothing about (ALX-4105).
          setRefused(attempted);
          read.reload();
          return;
        }
        setFailure(isOffline(error) ? null : code === 'FILL_AGENT_REQUIRED' ? t('prepare.agentRequired') : error instanceof Error ? error.message : String(error));
      },
    );
  };

  // A refusal about a plan that moved stays on the screen while the plan is prepared again, and after a preparation that
  // failed: the person sees why nothing started, and asks for the plan once more (ALX-4105).
  const planChangedNotice = refused !== null && refused === pressKey ? (
    <Stack gap={2} space={{ top: 3 }} data-testid="prepare-plan-changed">
      <Alert variant="problem"><AlertDescription>{t('prepare.planChanged')}</AlertDescription></Alert>
      {plan === undefined || read.error !== null ? (
        <InlineGroup flush>
          <Button variant="default" size="default" disabled={read.busy} disabledReason={read.busy ? t('prepare.loadingPlan') : ''} onClick={read.reload} data-testid="prepare-again">{t('prepare.prepareAgain')}</Button>
        </InlineGroup>
      ) : null}
    </Stack>
  ) : null;
  const readError = read.error === null ? null : <Alert variant="problem" space={{ top: 3 }} data-testid="prepare-error"><AlertDescription>{read.error}</AlertDescription></Alert>;

  if (requested.length === 0) return <Alert variant="problem" data-testid="prepare-empty"><AlertDescription>{t('prepare.noKinds')}</AlertDescription></Alert>;
  if (plan === undefined) {
    return <Stack gap={2} space={{ top: 3 }}>{planChangedNotice}{read.error === null ? <Skeleton shape="wide-block" data-testid="prepare-loading" /> : readError}</Stack>;
  }

  const deferredKinds = pluginsOnly ? skipped.filter((entry) => {
    const kind = planKindOf(plan, entry.kind);
    return entry.applicability === undefined && kind?.agentOnly && kind.applicability.state !== 'inapplicable';
  }) : [];
  const unfilled = new Map([...needsAgent, ...deferredKinds].map((entry) => [entry.kind, entry]));
  const leavesWholeKind = [...unfilled.keys()].some((kind) => planKindOf(plan, kind)?.agentOnly);
  const emptyFields = [...unfilled.values()].reduce((total, need) => total + need.fields.length, 0);
  const otherSkips = skipped.filter((entry) => !deferredKinds.includes(entry));
  const added = new Map(plan.added.map((entry) => [entry.kind, entry.neededBy]));
  /**
   * Why a kind stands skipped, in the reader's language (ALX-3122): the plan's code says it, the words it carries beside
   * the code are the command's own English and are shown only for a reason this page does not know.
   */
  const skipReason = (entry: FillPlanView['skipped'][number]): string => {
    const subject = entry.subject === undefined ? '' : kindName(plan, navigation, entry.subject, language) ?? entry.subject;
    if (entry.code === 'no-producer') return t('prepare.noProducer');
    if (entry.code === 'prerequisite-unproduced') return t('prepare.noPrerequisiteProducer', { kind: subject });
    if (entry.code === 'input-unproduced') return t('prepare.noInputProducer', { kind: subject });
    if (entry.code === 'agent-not-asked') return t('prepare.agentNotAsked');
    return entry.reason;
  };
  // The estimate beside the press: time, and the pause the product's setting takes when it names one.
  const minutes = fillEstimate(plan.units.length, requiresAgent && !pluginsOnly ? needsAgent.length : 0);
  const estimate = !pluginsOnly && requiresAgent && pauseAfter !== null
    ? t('prepare.estimatePause', { minutes, tokens: new Intl.NumberFormat(language).format(pauseAfter) })
    : t('prepare.estimateTime', { minutes });
  return (
    <Stack layout={STACK_LAYOUT.reading} grid gap={5} data-testid="prepare-panel">
      {wizard && !inline ? <Alert data-testid="prepare-wizard"><AlertDescription>{t('prepare.wizardIntro')}</AlertDescription></Alert> : null}
      {isolation !== null && !isolation.capable ? (
        unconfined === null ? (
          <Alert data-testid="prepare-isolation-question">
            <AlertDescription>
              {t('prepare.isolationQuestion', { reason: isolation.reason })}
              <InlineGroup space={{ top: 2 }}>
                <Button variant="default" size="default" disabled={isolationReason !== null} disabledReason={isolationReason ?? ''} onClick={() => saveIsolation(true)} data-testid="prepare-isolation-run">{t('prepare.isolationRun')}</Button>
                <Button variant="outline" size="default" disabled={isolationReason !== null} disabledReason={isolationReason ?? ''} onClick={() => saveIsolation(false)} data-testid="prepare-isolation-no">{t('prepare.isolationNo')}</Button>
              </InlineGroup>
            </AlertDescription>
          </Alert>
        ) : unconfined ? (
          <Alert data-testid="prepare-isolation-unconfined"><AlertDescription>{t('prepare.isolationUnconfined')} <TextLink href={PAGE_ADDRESSES.settings} onClick={(event) => { event.preventDefault(); context.open(PAGE_ADDRESSES.settings); }} data-testid="prepare-isolation-link">{t('prepare.isolationSettings')}</TextLink></AlertDescription></Alert>
        ) : (
          <Alert variant="problem" data-testid="prepare-isolation-denied"><AlertDescription>{t('prepare.isolationDenied')} <TextLink href={PAGE_ADDRESSES.settings} onClick={(event) => { event.preventDefault(); context.open(PAGE_ADDRESSES.settings); }} data-testid="prepare-isolation-link">{t('prepare.isolationSettings')}</TextLink></AlertDescription></Alert>
        )
      ) : null}
      <Stack row wrap align="center" justify="between" gap={3}>
        <Paragraph tone="secondary">{t('prepare.intro')}</Paragraph>
        <TextLink href={base + catalogueSelectionAddress(plan.requestedKinds.length > 0 ? plan.requestedKinds : requested)} onClick={(event) => { event.preventDefault(); context.open(catalogueSelectionAddress(plan.requestedKinds.length > 0 ? plan.requestedKinds : requested)); }} data-testid="prepare-change">
          {t('prepare.change')}
        </TextLink>
      </Stack>

      <Card data-testid="prepare-product">
        <CardHeader><CardTitle>{t('prepare.product')}</CardTitle></CardHeader>
        <CardContent>
          <InlineGroup><Text emphasis>{status.data?.product?.name ?? navigation?.product ?? t('brand.product')}</Text></InlineGroup>
          <PlainList flush>
            {/* The product's own repository is named by the product: where this machine keeps the folder is the settings' «Places» card, and a machine path is no reader's word (madarch-blko). */}
            <ListItem row gap={2} variant="trailing" density="tight" data-testid="prepare-product-repository">
              <Text emphasis>{t('prepare.productRepository')}</Text>
              <Text>{product.data?.name ?? status.data?.product?.name ?? navigation?.product ?? ''}</Text>
            </ListItem>
            {(status.data?.repositories ?? []).map((repository) => (
              <ListItem key={repository.name} row gap={2} variant="divided" density="tight" data-testid="prepare-repository">
                <Text>{repository.name}</Text>
                <Badge variant={repository.filled ? 'solid' : 'outline'}>{t(repository.filled ? 'prepare.repositoryFilled' : 'prepare.repositoryNotFilled')}</Badge>
              </ListItem>
            ))}
          </PlainList>
          {status.data === null ? <Skeleton shape="label" /> : null}
        </CardContent>
      </Card>

      <Card data-testid="prepare-set" aria-busy={read.busy || undefined}>
        <CardHeader><CardTitle>{t('prepare.finalSet')}</CardTitle></CardHeader>
        <CardContent>
          {inline ? (
            // The home's guide states the size of the set and keeps the whole list one press away: the wizard there is
            // for changing and starting, not for reading eighty kind rows before the first fill.
            <Stack row wrap align="center" gap={3} data-testid="prepare-inline-set">
              <Paragraph tone="secondary">{t('prepare.inlineSet', { count: plan.selectedKinds.length })}</Paragraph>
              <Button variant="outline" size="default" onClick={() => context.open(prepareAddress(plan.requestedKinds.length > 0 ? plan.requestedKinds : requested, pluginsOnly, true))} data-testid="prepare-open-plan">
                {t('prepare.openPlan')}
              </Button>
            </Stack>
          ) : (
            <>
          {plan.steps.length === 0 ? null : (
            <FillSteps steps={plan.steps} navigation={context}
              kindName={(kind) => kindName(plan, navigation, kind, language)}
              pluginName={(name) => {
                const labels = plan.plugins.find(plugin => plugin.name === name)?.labels;
                return labels?.[language] ?? labels?.['en'];
              }} />
          )}
          <Disclosure open={plan.steps.length === 0 ? true : undefined} data-testid="prepare-coverage">
            <DisclosureSummary small>{t('fillSteps.coverage')}</DisclosureSummary>
          <PlainList flush grid gap={2}>
            {plan.selectedKinds.map((kind, at) => {
              const filled = filledBy(planKindOf(plan, kind));
              const needed = added.get(kind);
              return (
                <ListItem key={kind} variant="divided" density="normal" data-testid="prepare-kind">
                  <Stack row wrap align="baseline" gapX={2}>
                    <Text emphasis>{at + 1}{t('common.numberSuffix')}{kindName(plan, navigation, kind, language) ?? kind}</Text>
                    {needed === undefined ? null : <Text small muted>{t('common.separator').trimStart()}{t('prepare.neededFor', { kind: kindName(plan, navigation, needed, language) ?? needed })}</Text>}
                  </Stack>
                  {filled.plugins.length === 0 ? null : <Paragraph small tone="muted" data-testid="prepare-plugins">{t('prepare.pluginsLine')} <PluginNames names={filled.plugins} plan={plan} language={language} /></Paragraph>}
                  {filled.agent.length === 0 ? null : <Paragraph small tone="muted" data-testid="prepare-agent-fields">{t('prepare.agentLine', { fields: filled.agent.map((field) => fieldLabel(plan, kind, field, language)).join(', ') })}</Paragraph>}
                  {filled.plugins.length === 0 && filled.agent.length === 0 ? <Paragraph small tone="muted">{t('prepare.noFields')}</Paragraph> : null}
                </ListItem>
              );
            })}
          </PlainList>
          </Disclosure>
          {otherSkips.length === 0 ? null : (
            <Stack grid gap={2} space={{ top: 3 }} data-testid="prepare-skipped">
              <Text small emphasis>{t('prepare.skippedTitle')}</Text>
              <PlainList flush>
                {otherSkips.map((entry) => (
                  <ListItem key={`${entry.kind}:${entry.fields.join(',')}`} small muted>
                    <Text emphasis>{kindName(plan, navigation, entry.kind, language) ?? entry.kind}</Text>{t('common.separator')}
                    {entry.applicability === undefined ? skipReason(entry) : (
                      <>
                        <Text>{t(`applicability.state.${entry.applicability.state}`)}</Text>
                        <Paragraph>{t('applicability.reason', { reason: entry.applicability.reason })}</Paragraph>
                        {entry.applicability.ancestor === undefined ? null : <Paragraph>{t('applicability.ancestor', { kind: kindName(plan, navigation, entry.applicability.ancestor, language) ?? entry.applicability.ancestor })}</Paragraph>}
                      </>
                    )}
                    {pluginsOnly && entry.applicability === undefined && entry.fields.length > 0 ? (
                      <Paragraph>{t('prepare.unfilledFields', { fields: entry.fields.map((field) => fieldLabel(plan, entry.kind, field, language)).join(', ') })}</Paragraph>
                    ) : null}
                  </ListItem>
                ))}
              </PlainList>
            </Stack>
          )}
            </>
          )}
        </CardContent>
      </Card>

      <Card data-testid="prepare-controls">
        <CardHeader><CardTitle>{t('prepare.who')}</CardTitle></CardHeader>
        <CardContent>
          {agents.data === null && agents.error === null ? <Skeleton shape="panel" data-testid="prepare-agents-loading" /> : null}
          {agents.error === null ? null : <Paragraph role="alert" small data-testid="prepare-agents-error">{agents.error}</Paragraph>}
          {agents.data === null ? null : (
            <RadioGroup value={who} onValueChange={choose} aria-label={t('prepare.who')} space={{ bottom: 3 }} data-testid="prepare-who">
              {agents.data.agents.map((offer) => (
                <ChoiceCard key={offer.id} data-testid={`prepare-agent-${offer.id}`} data-chosen={agent === offer.id ? 'true' : 'false'} data-available={agentUsable(offer) ? 'true' : 'false'}>
                  <RadioGroupItem value={offer.id} aria-label={offer.label} disabled={!agentUsable(offer)} aria-describedby={!agentUsable(offer) ? `${descriptionId}-${offer.id}` : undefined} />
                  <Text grow small>
                    <Text block emphasis>{offer.label}</Text>
                    <Text block muted id={`${descriptionId}-${offer.id}`} data-testid={`prepare-agent-state-${offer.id}`}>
                    {!offer.installed ? (
                      <>{t('prepare.agentNotInstalled')} <TextLink href={PAGE_ADDRESSES.settings} onClick={(event) => { event.preventDefault(); context.open(PAGE_ADDRESSES.settings); }} data-testid={`prepare-agent-install-${offer.id}`}>{t('prepare.agentInstall')}</TextLink></>
                    ) : offer.auth === 'configured' ? t('prepare.agentAuthorized') : offer.auth === 'missing' ? t('prepare.agentNotAuthorized', { agent: offer.label }) : t('prepare.agentAuthorizationUnknown', { agent: offer.label })}
                  </Text>
                  {agentAuthSignal(offer) === null ? null : (
                    <Text block breakAll mono small muted data-testid={`prepare-agent-auth-signal-${offer.id}`} data-auth-signal={offer.auth}>{agentAuthSignal(offer)}</Text>
                  )}
                  </Text>
                </ChoiceCard>
              ))}
              <ChoiceCard data-testid="prepare-plugins-only-choice" data-chosen={pluginsOnly ? 'true' : 'false'}>
                <RadioGroupItem value={PLUGINS_ONLY} aria-label={t('prepare.pluginsOnly')} data-testid="prepare-plugins-only" />
                <Text grow small>
                  <Text block emphasis>{t('prepare.pluginsOnly')}</Text>
                  <Text block muted>{t('prepare.pluginsOnlyNote')}</Text>
                </Text>
              </ChoiceCard>
            </RadioGroup>
          )}
          {pluginsOnly && unfilled.size > 0 ? (
            <Disclosure open space={{ bottom: 3 }} data-testid="prepare-unfilled">
              <DisclosureSummary small muted data-testid="prepare-unfilled-summary">
                {leavesWholeKind ? t('prepare.unfilledDetails') : t('prepare.unfilledSummary', { fields: t('prepare.fieldsN', { count: emptyFields }), kinds: t('prepare.kindsN', { count: unfilled.size }) })}
              </DisclosureSummary>
              <PlainList flush space={{ top: 2 }}>
                {[...unfilled.values()].map((need) => {
                  const kind = kindName(plan, navigation, need.kind, language) ?? need.kind;
                  const fields = need.fields.map((field) => fieldLabel(plan, need.kind, field, language)).join(', ');
                  const wholeKind = planKindOf(plan, need.kind)?.agentOnly === true;
                  return (
                    <ListItem key={need.kind} small muted data-testid="prepare-unfilled-kind">
                      {wholeKind ? t('prepare.unfilledWholeKind', { kind }) : t('prepare.unfilledKind', { kind, fields })}
                      {wholeKind && fields !== '' ? <Paragraph>{t('prepare.unfilledFields', { fields })}</Paragraph> : null}
                    </ListItem>
                  );
                })}
              </PlainList>
            </Disclosure>
          ) : null}
          {!pluginsOnly && requiresAgent ? (
            <Stack row wrap align="end" gap={4}>
              {modelChoice === null ? null : (
                <FieldLabel stacked small>{t('prepare.modelChoice')}
                  <ChoiceMenu label={t('prepare.modelChoice')} testId="prepare-model" value={modelValue} onChange={(next) => { setModel(next); setSavedDefaults('idle'); }} options={modelChoice.values.map((entry) => ({ value: entry.value, label: entry.name }))} />
                </FieldLabel>
              )}
              {reasoningChoice === null ? null : (
                <FieldLabel stacked small>{t('prepare.reasoningChoice')}
                  <ChoiceMenu label={t('prepare.reasoningChoice')} testId="prepare-reasoning" value={reasoningValue} onChange={(next) => { setReasoning(next); setSavedDefaults('idle'); }} options={reasoningChoice.values.map((entry) => ({ value: entry.value, label: entry.name }))} />
                </FieldLabel>
              )}
              {modelChoice === null && reasoningChoice === null ? null : (
                <InlineGroup flush>
                  <Button variant="default" size="default" disabled={defaultsReason !== null} disabledReason={defaultsReason ?? ''} onClick={saveDefaults} data-testid="prepare-save-defaults">{t(savedDefaults === 'saved' ? 'prepare.savedDefaults' : 'prepare.saveDefaults')}</Button>
                </InlineGroup>
              )}
            </Stack>
          ) : null}
          {!pluginsOnly && requiresAgent ? (
            <Paragraph small tone="muted" space={{ top: 2 }} data-testid="prepare-pause-note">
              {pauseAfter === null ? t('prepare.pauseOff') : t('prepare.pauseAfter', { tokens: new Intl.NumberFormat(language).format(pauseAfter) })}
              {' '}<TextLink href={PAGE_ADDRESSES.settings} onClick={(event) => { event.preventDefault(); context.open(PAGE_ADDRESSES.settings); }} data-testid="prepare-pause-settings">{t('prepare.pauseSettings')}</TextLink>
            </Paragraph>
          ) : null}
          {!pluginsOnly && requiresAgent ? (
            <Stack grid gap={2} space={{ top: 3 }} data-testid="prepare-bounds">
              <Stack row wrap align="end" gap={4}>
                <FieldLabel stacked small>{t('prepare.tokenCapLabel')}
                  <Input
                    data-testid="prepare-token-cap"
                    inputMode="numeric"
                    autoComplete="off"
                    value={tokenCapShown}
                    aria-invalid={bounds.invalid === 'tokenCap'}
                    aria-describedby={`${descriptionId}-bounds`}
                    onInput={(event) => setTokenCapText(event.currentTarget.value)}
                  />
                </FieldLabel>
                <FieldLabel stacked small>{t('prepare.retriesLabel')}
                  <Input
                    data-testid="prepare-retries"
                    inputMode="numeric"
                    autoComplete="off"
                    value={retriesShown}
                    aria-invalid={bounds.invalid === 'retries'}
                    aria-describedby={`${descriptionId}-bounds`}
                    onInput={(event) => setRetriesText(event.currentTarget.value)}
                  />
                </FieldLabel>
              </Stack>
              <Paragraph small tone="muted" id={`${descriptionId}-bounds`} data-testid="prepare-bounds-note">
                {boundsReason ?? t('prepare.boundsNote')}
              </Paragraph>
            </Stack>
          ) : null}
          {errors.map((error) => <Alert key={error.kind} variant="problem" space={{ top: 3 }} data-testid="prepare-plan-error"><AlertDescription>{t('prepare.planError', { kind: kindName(plan, navigation, error.kind, language) ?? error.kind, message: error.plugin === undefined ? error.message : t('prepare.missingPlugin', { plugin: error.plugin }) })}</AlertDescription></Alert>)}
          {planChangedNotice}
          {readError}
          {failure === null ? null : <Alert variant="problem" space={{ top: 3 }}><AlertDescription>{failure}</AlertDescription></Alert>}
          <Stack row wrap align="center" gap={3} space={{ top: 4 }}>
            <Button variant="default" size="default" disabled={runDisabledReason !== null} disabledReason={runDisabledReason ?? ''} onClick={run} data-testid="prepare-run">
              {t(busy ? 'prepare.starting' : refused !== null && refused === pressKey && confirmable !== undefined ? 'prepare.confirmRun' : 'prepare.run')}
            </Button>
            {runnable ? <Text small muted data-testid="prepare-estimate">{estimate}</Text> : null}
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
}
