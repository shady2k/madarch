import { runPhaseFacet } from './run-phase.js';
import { FillSteps, FillStepSummary } from './fill-steps.js';
import { follow } from './relations.js';

/**
 * The run page (decision 0036, sections 7 and 8): one fill run's progress per kind and plugin, its result, the reader's
 * pause and stop, and a log written for a person — no engine trace, no machine path and no internal id. The run is the
 * server's durable state (`/api/fill-runs/<id>`); the page follows it through `/api/events` and a one-second tick
 * while the run is live.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { CheckIcon, MinusIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { Progress } from './ui/progress.js';
import { SegmentedBar, type SegmentedBarProps, type SegmentedBarSegment } from './ui/segmented-bar.js';
import { Skeleton } from './ui/skeleton.js';
import { FieldLabel, InlineGroup, ListItem, Metadata, Paragraph, PlainList, Stack, Text, TextLink } from './ui/typography.js';
import { TechnicalText } from './ui/technical-text.js';
import {
  finishFillRunPartial, isOffline, pauseFillRun, noticeMoves, planKindsOf, readFillRun, resumeFillRun, stopFillRun, useChangeStream, useCommandRead,
  type FillPlanView, type FillRunCompletion, type FillRunDetail, type FillRunGroup, type FillRunWait,
} from './command.js';
import { fetchFillPlan } from '../client.js';
import { Input } from './ui/input.js';
import { entityAddress, logsAddress, prepareAddress, RUNS_PAGE } from '../address.js';
import { InlineCode } from './ui/inline-content.js';
import { OfflineAction } from './ui/offline-action.js';
import { useConnection } from '../connection.js';
import { kindName } from './plan-words.js';
import { formatCompactNumber, formatExactNumber, publishedFactsWords } from './format.js';
import { runRefusalWords } from '../run-refusal.js';
import type { SectionContext } from './types.js';

const LIVE = ['queued', 'running', 'paused', 'cancelling'];
const STOPPABLE = ['queued', 'running', 'paused', 'cancelling'];
/** The phases a group's own work has ended in, whatever the run around it is still doing (ALX-3448, item 4). */
const GROUP_SETTLED = ['done', 'failed', 'skipped', 'cancelled', 'stopped'];

/** The words a run's own event kinds take; the events' trace text is never shown. */
export const EVENT_WORDS: Readonly<Record<string, string>> = {
  'run-planned': 'planned',
  'run-started': 'started',
  'run-paused': 'paused',
  'run-resumed': 'resumed',
  'run-cancelling': 'cancelling',
  'run-cancelled': 'cancelled',
  'run-completed': 'completed',
  'run-completed-partial': 'partial',
  'run-failed': 'failed',
  'run-blocked': 'blocked',
  'stage-planned': 'stagePlanned',
  'stage-found-nothing': 'foundNothing',
  'unit-published': 'unitPublished',
  'unit-failed': 'unitFailed',
  'unit-blocked': 'unitBlocked',
  'unit-retried': 'unitRetried',
  'unit-planned': 'unitPlanned',
  'unit-skipped': 'unitSkipped',
};

/** The classes of failure the run journal can name, each with the next thing a person does about it. */
export type RunCause = 'sandbox' | 'plugin' | 'agent' | 'agentRestore' | 'cap' | 'dependency' | 'timeout' | 'unknown';

/** What a failure's own words say about its cause: the classes the run journal names, never the raw summary. */
export function runCauseOf(summary: string): RunCause {
  const folded = [...summary].map((character) => character === 'ſ' ? 's' : character === 'K' ? 'k'
    : character >= 'A' && character <= 'Z' ? character.toLowerCase() : character).join('');
  if (folded.includes('acp context could not be restored')) return 'agentRestore';
  if (['cgroup', 'subtree_control', 'madarch_plugin_sandbox', 'sandbox'].some((word) => folded.includes(word))) return 'sandbox';
  if (["plugin is pinned", 'closure', 'hashes to', "needs a person's approval", 'plugin'].some((word) => folded.includes(word))) return 'plugin';
  if (['token cap', 'token bound', 'tokens'].some((word) => folded.includes(word))) return 'cap';
  if (['agent', 'acp', 'auth', 'sign in', 'adapter'].some((word) => folded.includes(word))) return 'agent';
  if (['wait for a dependency', 'waits for a dependency', 'dependency', 'blocked'].some((word) => folded.includes(word))) return 'dependency';
  if (['deadline', 'timed out', 'timeout', 'heartbeat'].some((word) => folded.includes(word))) return 'timeout';
  return 'unknown';
}

/** The group a run event belongs to: the unit's own id ends its stage's path (`plugin-turns/disk:code.file`). */
function groupOf(groups: readonly FillRunGroup[], text: string): FillRunGroup | undefined {
  const unit = text.slice(text.lastIndexOf('/') + 1);
  return groups.find((group) => {
    const prefix = `${group.plugin}:${group.kind}`;
    return unit === prefix || unit.startsWith(`${prefix}@`) || unit.startsWith(`${prefix}/`);
  });
}

/**
 * The kind and the plugin a run event names: its group's when the run recorded one, and else the unit id's own parts —
 * a unit is `<plugin>:<kind>` behind its stage's path, with `@<vertex>` or `#<hash>` after it. A run pressed outside the
 * page records no groups, and its failures still say which kind and which plugin they are about.
 */
function unitPartsOf(groups: readonly FillRunGroup[], text: string): { readonly kind: string; readonly plugin: string } | undefined {
  const group = groupOf(groups, text);
  if (group !== undefined) return { kind: group.kind, plugin: group.plugin };
  const unit = text.slice(text.lastIndexOf('/') + 1);
  const colon = unit.indexOf(':');
  if (colon <= 0) return undefined;
  const kind = (unit.slice(colon + 1).split('@')[0] ?? '').split('#')[0] ?? '';
  return kind === '' ? undefined : { kind, plugin: unit.slice(0, colon) };
}

function seconds(value: number): number {
  return Math.max(0, Math.round(value / 1000));
}

/**
 * What one group of a kind and a plugin came to, in entities (madarch-64o5.106): the run page counts what the producer
 * created and changed, never the engine's own work units. The producer's own answer supplies the cause when it wrote
 * nothing, and the agent's exchange says what it opened when it stated no reason of its own.
 */
export interface GroupResult {
  readonly created: number;
  readonly updated: number;
  /** Whether the plugin runs an agent, as the plan declares it. */
  readonly agent: boolean;
  /** The group's own phase: done, failed, skipped, cancelled, waiting or running. */
  readonly phase: string;
  /** The producer's own stated reason, when it stated one. */
  readonly reason?: string;
  /** The code of the engine's refusal the reason's sentence names, when it is one (ALX-3148, item 5). */
  readonly refusal?: { readonly code: string };
  /** The producer's own answer: completed, unchanged, empty, inapplicable, abstained or failed. */
  readonly outcome?: string;
  /** The facts the unit's own answer says it produced: what it found, whether the run wrote them anew or already held them. */
  readonly produced?: number;
  /** What the group's agent opened, how many files it was handed, and how many tool calls it made. */
  readonly opened?: number;
  readonly files?: number;
  readonly calls?: number;
}

export function groupResultOf(run: FillRunDetail, group: FillRunGroup, agentOf: (plugin: string) => boolean): GroupResult {
  const counted = (run.entities ?? []).find((one) => one.plugin === group.plugin && one.kind === group.kind);
  const outcomes = (run.outcomes ?? []).filter((one) => one.plugin === group.plugin && one.kind === group.kind);
  const exchange = (run.agentExchanges ?? []).find((one) => one.unit === `${group.plugin}:${group.kind}` || one.unit.startsWith(`${group.plugin}:${group.kind}@`) || one.unit.startsWith(`${group.plugin}:${group.kind}#`));
  const stated = outcomes.find((one) => one.reason !== undefined);
  const reason = stated?.reason;
  const refusal = stated?.refusal;
  return {
    created: counted?.created ?? 0, updated: counted?.updated ?? 0,
    // The plan names which plugins run an agent, but it is read apart from the run and may be absent: the agent's own
    // exchange names its producer too.
    agent: agentOf(group.plugin) || exchange !== undefined, phase: group.phase,
    ...(reason === undefined ? {} : { reason }),
    ...(refusal === undefined ? {} : { refusal }),
    ...(outcomes.at(-1) === undefined ? {} : { outcome: outcomes.at(-1)!.outcome, produced: outcomes.at(-1)!.produced }),
    ...(exchange === undefined ? {} : { opened: exchange.opened.length, files: exchange.given.filesTotal, calls: exchange.steps.filter((step) => step.kind === 'tool-call').length }),
  };
}

/**
 * What a producer created and changed of one kind, in the reader's words. The label stands first and the counts after
 * it, so no label needs a case the manifest does not declare: a kind's names are one and many, and «создано 3» reads the
 * same for any of them.
 */
export function writtenWords(kind: string, created: number, updated: number, t: TFunction): string {
  if (created > 0 && updated > 0) return t('knowledge.fillRun.result.kindCounts', { kind, created, updated });
  return created > 0 ? t('knowledge.fillRun.result.kindCreated', { kind, count: created }) : t('knowledge.fillRun.result.kindUpdated', { kind, count: updated });
}

/**
 * What a group's own work came to, in the reader's words: the entities it wrote, or why it wrote none. Only a group that
 * finished its own search says what it found: a failure, a stop, a skip, and a group whose run ended before it was
 * reached (it waits) are not a search that found nothing, so those groups state their phase and never «ничего не
 * создано».
 */
export function groupResultWords(result: GroupResult, kind: string, t: TFunction): string | null {
  if (result.created > 0 || result.updated > 0) return writtenWords(kind, result.created, result.updated, t);
  // A repeat of the same fill found the entities and found them already written (madarch-repeat-fill-unchanged-words-
  // 7wc96): the unit's own answer states the facts it produced, so a run that changed nothing is not a run that found
  // nothing, and «плагин не нашёл ни одной сущности» is said only by a unit that ended with nothing to write.
  if (result.outcome === 'unchanged' || (result.produced ?? 0) > 0) return t('knowledge.fillRun.result.unchanged');
  if (result.phase !== 'done') return null;
  if (result.outcome === 'inapplicable') return t('knowledge.fillRun.completion.inapplicable');
  return t(result.agent ? 'knowledge.fillRun.result.nothingAgent' : 'knowledge.fillRun.result.nothingPlugin');
}

/** Why a group that wrote nothing wrote nothing, as the page states it beside its result. A cause the engine recorded
 * with a refusal's code is worded in the reader's language, the way the run's own answer words it: the engine's sentence,
 * with the local path and the closure's hash it names, never stands in the open (ALX-3148, item 5). */
export function groupCauseWords(result: GroupResult, t: TFunction): string | null {
  if (result.created > 0 || result.updated > 0) return null;
  if (result.reason !== undefined && result.reason.trim() !== '') {
    return runRefusalWords(result.refusal?.code, t) ?? t('knowledge.fillRun.result.reason', { reason: result.reason });
  }
  // Only a producer that looked and found nothing says what it opened: a group that failed, was stopped, was skipped, was
  // never reached, or changed nothing is not one of them.
  if (result.outcome === 'unchanged' || (result.produced ?? 0) > 0 || result.phase !== 'done') return null;
  if (!result.agent) return null;
  if (result.calls === 0 && (result.opened ?? 0) === 0) return t('knowledge.fillRun.result.agentOpenedNone');
  if ((result.opened ?? 0) === 0 && (result.files ?? 0) > 0) return t('knowledge.fillRun.result.agentOpenedZero', { files: result.files });
  return null;
}

/**
 * The run's own result, as its title states it: what it wrote, or that it wrote nothing and who found nothing. The
 * count is of the run's entities, each one once (madarch-stm0.12): a file both a files plugin and a Git plugin asserted
 * is one entity the run wrote, so the title reads the kinds' distinct totals and never their producer rows' sum.
 */
export function runResultWords(run: FillRunDetail, agentOf: (plugin: string) => boolean, labelOf: (kind: string) => string | undefined, t: TFunction): string {
  const counted = (run.entityTotals ?? []).filter((one) => one.created + one.updated > 0);
  if (counted.length > 0) {
    const kinds = [...new Set(counted.map((one) => one.kind))];
    if (kinds.length === 1) {
      const kind = kinds[0]!;
      return writtenWords(labelOf(kind) ?? kind, counted.reduce((sum, one) => sum + one.created, 0), counted.reduce((sum, one) => sum + one.updated, 0), t);
    }
    const created = counted.reduce((sum, one) => sum + one.created, 0), updated = counted.reduce((sum, one) => sum + one.updated, 0);
    return [
      ...(created === 0 ? [] : [t('knowledge.fillRun.result.createdEntities', { count: created })]),
      // The first words of a title start with a capital: «Изменено 2 сущности», never «изменено 2 сущности».
      ...(updated === 0 ? [] : [t(created === 0 ? 'knowledge.fillRun.result.updatedEntitiesFirst' : 'knowledge.fillRun.result.updatedEntities', { count: updated })]),
    ].join(', ');
  }
  // A run that failed or was stopped wrote nothing because it did not finish, and its title says so, never that its
  // producers looked and found nothing.
  if (run.phase === 'failed' || run.phase === 'stopped') return t(`knowledge.fillRun.final.${run.phase}`);
  const outcomes = run.outcomes ?? [];
  // A run that wrote nothing because a kind waited on a producer that answered without facts says what it waited on
  // (ALX-3959): «Ничего не создано: ждёт «Домены» (ответ: не нашёл)», never a bare «не нашёл ни одной сущности» that
  // hides a skip the reader has to act on. The block stands before any unit's finding: a prerequisite that ran in this
  // run and changed nothing must not answer for the skip the reader has to act on (the review of ALX-3959, finding 2).
  const refused = runStopOf(run);
  if (refused.kind === 'dependency-blocked' && refused.producer !== undefined) {
    const kind = refused.producer.kind;
    return t('knowledge.fillRun.result.waitsFor', { kind: labelOf(kind) ?? kind, answer: answerWords(refused.producer, t) });
  }
  // A movement that wrote nothing is told as one when any unit's own answer says it read the product and found its
  // entities already written (madarch-repeat-fill-unchanged-words-7wc96): a mixed repeat — one unit that found everything
  // recorded, another that found nothing to write — changed nothing either, and «плагин не нашёл ни одной сущности» would
  // contradict the row of the unit that did find them (the review of ALX-3478, finding 4). Only a run whose every unit
  // found nothing says that. A healthy repeat inherits every unit it found unchanged, and those records are the answer
  // that nothing was written: filtering them out left the title of such a run saying «не нашёл ни одной сущности» against
  // its own rows (the review of ALX-3959, finding 2). An inherited `abstained` states `abstained` and produced nothing,
  // so it never reaches this branch.
  if (outcomes.some((one) => one.outcome === 'unchanged' || (one.produced ?? 0) > 0)) return t('knowledge.fillRun.result.unchanged');
  const producers = new Set(run.groups.filter((group) => group.total > 0).map((group) => groupResultOf(run, group, agentOf).agent ? 'agent' : 'plugin'));
  if (producers.size === 1) return t(producers.has('agent') ? 'knowledge.fillRun.result.nothingAgent' : 'knowledge.fillRun.result.nothingPlugin');
  return t('knowledge.fillRun.result.nothing');
}

/**
 * How a run stopped, as the run itself recorded it (ADR 0042, U1): from the persisted producer completions and the block
 * the run recorded, never from the words of an engine sentence. `partial-facts` published what it could read and left
 * the rest out; `abstained` published nothing and found nothing; `inapplicable` had nothing to search; `stopped` is a
 * person's stop; `dependency-blocked` waits on a producer whose own answer explains it; `failed` is an error; `none` is a
 * run that ended complete and whose producers state nothing a reader needs.
 *
 * The producers decide the explanation whatever the run's own phase says: an `inapplicable` search and a partial answer
 * that published its facts end a run `succeeded`, and their cause is still what a reader came for.
 */
export type RunStopKind = 'partial-facts' | 'partial' | 'abstained' | 'inapplicable' | 'stopped' | 'token-cap' | 'dependency-blocked' | 'failed' | 'none';

/** What the reader is told about how a run ended, and the completion that explains it. */
export interface RunStop {
  readonly kind: RunStopKind;
  /** The producer whose own completion explains the end, when the run recorded one. */
  readonly producer?: FillRunCompletion;
  /** The unit that waits on another: the dependant a block names. */
  readonly waiting?: string;
  /** What that unit waits on, for the link and for the cause a sentence older than this projection names. */
  readonly wait?: FillRunWait;
}

/**
 * The producer that left the work incomplete: one that published nothing while others did comes first, then a search with
 * nothing to search, then an answer that could not read everything. An `unchanged` completion publishes nothing of its
 * own and is never the explanation, whatever count it inherited.
 */
function incompleteProducer(outcomes: readonly FillRunCompletion[]): FillRunCompletion | undefined {
  const published = outcomes.filter((one) => one.outcome !== 'unchanged');
  return published.find((one) => one.outcome === 'abstained' || one.outcome === 'empty')
    ?? published.find((one) => one.outcome === 'inapplicable')
    ?? published.find((one) => one.end === 'partial')
    ?? published.find((one) => (one.problems ?? 0) > 0);
}

/** A run's end, read from its own records: the phase, the completions its producers wrote, and the units that waited. */
export function runStopOf(run: FillRunDetail): RunStop {
  const outcomes = run.outcomes ?? [];
  const completionOf = (unitId: string | undefined, generation?: number): FillRunCompletion | undefined =>
    unitId === undefined ? undefined : outcomes.find((one) => one.unitId === unitId && (generation === undefined || one.generation === generation));
  // A person's stop is the whole answer: the run did not fail, and nothing about its producers explains it.
  if (run.phase === 'stopped') return { kind: 'stopped' };
  if (run.final && run.tokenCap !== undefined && run.agentUsage?.stops?.some(stop => stop.scope === 'run' && stop.bound === 'tokens') === true) {
    return { kind: 'token-cap' };
  }
  // A dependant that waits on a producer states that producer's own completion, from the generation it checked.
  const waiting = run.units.find((unit) => unit.wait?.cause === 'producer' || unit.wait?.cause === 'root' || unit.wait?.cause === 'missing-parent');
  if (waiting !== undefined) {
    return { kind: 'dependency-blocked', waiting: waiting.unitId, ...(waiting.wait!.completion === undefined ? { wait: waiting.wait! } : { producer: waiting.wait!.completion, wait: waiting.wait! }) };
  }
  const failed = run.units.find((unit) => unit.phase === 'failed');
  const producer = completionOf(failed?.unitId, failed?.generation);
  if (run.phase === 'failed' || (run.phase === 'partial' && producer?.outcome === 'failed')) {
    return { kind: 'failed', ...(producer === undefined ? {} : { producer }) };
  }
  const gap = incompleteProducer(outcomes);
  if (gap !== undefined) {
    // The producer's own answer names the end: nothing to search, nothing found, or facts published with the rest unread.
    if (gap.outcome === 'inapplicable') return { kind: 'inapplicable', producer: gap };
    if (gap.outcome === 'abstained' || gap.outcome === 'empty') return { kind: 'abstained', producer: gap };
    return { kind: 'partial-facts', producer: gap };
  }
  if (run.phase !== 'partial') return { kind: 'none' };
  // A partial run whose producers state nothing they could not read: the run itself is the answer.
  const published = outcomes.filter((one) => one.produced > 0 && one.outcome !== 'unchanged');
  return { kind: published.length > 0 ? 'partial-facts' : 'partial' };
}

/** One producer completion in the reader's words: what that producer's own answer came to, never an engine state. */
export function completionWords(completion: FillRunCompletion, t: TFunction): string {
  // A completion a run inherited carries the producing run's own answer (ALX-3959): the alias «unchanged» is the fill's
  // own bookkeeping, and the row states what the producer actually said.
  const outcome = completion.answer ?? completion.outcome;
  if (outcome === 'failed') return t('knowledge.fillRun.completion.failed');
  if (outcome === 'abstained' || outcome === 'empty') return t('knowledge.fillRun.completion.abstained');
  if (outcome === 'inapplicable') return t('knowledge.fillRun.completion.inapplicable');
  if (outcome === 'unchanged') return t('knowledge.fillRun.completion.unchanged');
  if (completion.end === 'partial') return t('knowledge.fillRun.completion.partialWithFacts');
  if ((completion.problems ?? 0) > 0) return t('knowledge.fillRun.completion.withProblems');
  return t('knowledge.fillRun.completion.completed');
}

/**
 * A producer's answer as a short clause, for a sentence that already says nothing was created: «ответ: не нашёл»
 * (ALX-3959). It is the producer's own answer, so an inherited completion states what the run that answered said.
 */
export function answerWords(completion: FillRunCompletion, t: TFunction): string {
  const outcome = completion.answer ?? completion.outcome;
  if (outcome === 'failed') return t('knowledge.fillRun.answer.failed');
  if (outcome === 'abstained' || outcome === 'empty') return t('knowledge.fillRun.answer.abstained');
  if (outcome === 'inapplicable') return t('knowledge.fillRun.answer.inapplicable');
  if (outcome === 'unchanged') return t('knowledge.fillRun.answer.unchanged');
  if (completion.end === 'partial' || (completion.problems ?? 0) > 0) return t('knowledge.fillRun.answer.partial');
  return t('knowledge.fillRun.answer.completed');
}

/** The producer a completion belongs to, as one phrase: the kind it fills and the plugin or agent that filled it. */
export function producerWords(completion: Pick<FillRunCompletion, 'kind' | 'plugin'>, labelOf: (kind: string) => string | undefined, pluginName: (name: string) => string | undefined, t: TFunction): string {
  return t('knowledge.fillRun.producer', { kind: labelOf(completion.kind) ?? completion.kind, plugin: pluginName(completion.plugin) ?? completion.plugin });
}

/** The next thing a person does about each end, as the page states it beside the cause. */
const STOP_NEXT: Readonly<Record<Exclude<RunStopKind, 'none'>, string>> = {
  'partial-facts': 'partialFacts',
  partial: 'retry',
  abstained: 'abstained',
  inapplicable: 'inapplicable',
  stopped: 'stopped',
  // A cap is not a failure to fix and retry blindly: raising it is the act the run needs, and the words say so.
  'token-cap': 'cap',
  'dependency-blocked': 'dependency',
  failed: 'failed',
};

/** The ends a person can act on with a new fill now; an empty search and a person's stop offer it, a blocked run does not. */
const STOP_RETRY: readonly RunStopKind[] = ['partial-facts', 'partial', 'failed', 'dependency-blocked', 'stopped', 'token-cap'];

/**
 * The ends that stand as a problem when the run itself did not succeed: the rest are the run's own honest answers, and a
 * run that reached its coverage states them quietly even where a producer ended inapplicable or read only part of its
 * places (ADR 0042, U1).
 */
const STOP_ALARMING: readonly RunStopKind[] = ['partial-facts', 'partial', 'abstained', 'failed', 'dependency-blocked', 'token-cap'];

/**
 * What a waiting unit waits on, in the reader's words (ADR 0042, U1). The completion answers when the run holds exactly
 * the unit and generation the sentence named; a record that names no generation the run can pin, or a unit without a
 * completion, still names the unit and leaves the numbers to its own rows.
 */
export function waitWords(wait: FillRunWait, labelOf: (kind: string) => string | undefined, pluginName: (name: string) => string | undefined, t: TFunction): string {
  // The role that stood empty is the block's own sentence, and the producer the run checked is a fact beside it (ALX-3959):
  // a role a kind's key edges require is satisfied by a producer, so a card that names only the missing role leaves a
  // reader without who answered it, which generation, and what that answer was — the very facts the skip is about.
  const missing = wait.cause !== 'missing-parent'
    ? undefined
    : wait.parentKinds !== undefined
      ? t('knowledge.fillRun.missingParentAlternatives', { kinds: wait.parentKinds.map(kind => labelOf(kind) ?? kind).join(', ') })
      : t('knowledge.fillRun.missingParent', { kind: labelOf(wait.parentKind ?? '') ?? wait.parentKind ?? '' });
  if (wait.completion !== undefined) {
    const producer = producerWords(wait.completion, labelOf, pluginName, t);
    const outcome = completionWords(wait.completion, t);
    if (missing !== undefined) {
      return wait.generation === undefined
        ? t('knowledge.fillRun.missingParentWaits', { missing, producer, outcome })
        : t('knowledge.fillRun.missingParentWaitsGeneration', { missing, producer, generation: wait.generation, outcome });
    }
    return wait.generation === undefined
      ? t('knowledge.fillRun.unitWaits', { producer, outcome })
      : t('knowledge.fillRun.unitWaitsGeneration', { producer, generation: wait.generation, outcome });
  }
  if (missing !== undefined) return missing;
  const unit = wait.unitId === undefined ? '' : wait.generation === undefined ? wait.unitId : `${wait.unitId} (${t('knowledge.fillRun.generation', { generation: wait.generation })})`;
  if (wait.cause === 'child') return t('knowledge.fillRun.unitWaitsChild');
  return t(wait.cause === 'root' ? 'knowledge.fillRun.unitWaitsRoot' : 'knowledge.fillRun.unitWaitsUnknown', { unit });
}

/**
 * A producer's own reason as one sentence: a coded refusal is worded in the reader's language, and any other sentence
 * stands as the engine wrote it (ALX-3148, item 5).
 */
function inlineReasonOf(reason: string, refusal: { readonly code: string } | undefined, t: TFunction): string {
  return runRefusalWords(refusal?.code, t) ?? t('knowledge.fillRun.stopReason', { reason });
}

/**
 * A producer's own reason as the page states it: a coded refusal is worded first, and the engine's sentence — with the
 * local path and the closure's 64-character hash it names — stands behind the disclosure (ALX-3148, item 5). Any other
 * sentence keeps the place it always had.
 */
function refusalReasonOf(reason: string, refusal: { readonly code: string } | undefined, t: TFunction): ReactElement {
  const words = runRefusalWords(refusal?.code, t);
  if (words === undefined) return <Paragraph small tone="muted" data-testid="fill-run-stop-reason">{t('knowledge.fillRun.stopReason', { reason })}</Paragraph>;
  return (
    <Stack grid gap={1} data-testid="fill-run-stop-refusal-block">
      <Paragraph data-testid="fill-run-stop-refusal">{words}</Paragraph>
      <Disclosure data-testid="fill-run-stop-raw">
        <DisclosureSummary>{t('knowledge.fillRun.stopReasonRaw')}</DisclosureSummary>
        <TechnicalText>{reason}</TechnicalText>
      </Disclosure>
    </Stack>
  );
}

/** The four categories an agent's usage reports, in the order the bar and its legend keep them. */
const TOKEN_PARTS = [
  { key: 'input', paletteIndex: 1 },
  { key: 'output', paletteIndex: 2 },
  { key: 'cacheWrite', paletteIndex: 3 },
  { key: 'cacheRead', paletteIndex: 4 },
] as const;

type TokenCategory = (typeof TOKEN_PARTS)[number]['key'];

/** The catalogued words of one token category, each named here so the interface's word check reads them. */
function tokenCategoryWords(t: TFunction, key: TokenCategory): string {
  switch (key) {
    case 'input': return t('knowledge.fillRun.tokenCategories.input');
    case 'output': return t('knowledge.fillRun.tokenCategories.output');
    case 'cacheWrite': return t('knowledge.fillRun.tokenCategories.cacheWrite');
    case 'cacheRead': return t('knowledge.fillRun.tokenCategories.cacheRead');
  }
}


/** The four token counts an agent reports; a report's own `total` is not always their sum. */
interface TokenCounts {
  readonly input: number;
  readonly output: number;
  readonly cacheWrite: number;
  readonly cacheRead: number;
}

/**
 * One usage report as the kit's segmented bar (ALX-3474): each category is a part of the four summed, the report's own
 * `total` stands in the header, an estimate is marked rather than hidden, and a report whose turns stated nothing says
 * so once instead of drawing an empty bar.
 */
function tokenBar(
  { usage, total, estimated = false, incomplete = false }: { readonly usage: TokenCounts | null; readonly total: number; readonly estimated?: boolean; readonly incomplete?: boolean },
  t: TFunction,
  language: string,
): SegmentedBarProps {
  const label = t('knowledge.fillRun.tokensLabel');
  if (usage === null) {
    return { label, total: '', segments: [], summaryLabel: t('knowledge.fillRun.tokensUnknown'), emptyText: t('knowledge.fillRun.tokensUnknown') };
  }
  const exact = (value: number): string => formatExactNumber(value, language);
  const segments: readonly SegmentedBarSegment[] = TOKEN_PARTS.map((part) => {
    const value = usage[part.key];
    return {
      key: part.key, label: tokenCategoryWords(t, part.key), value,
      formattedValue: formatCompactNumber(value, language), exactValue: exact(value), paletteIndex: part.paletteIndex,
    };
  });
  return {
    label,
    total: formatCompactNumber(total, language),
    totalTitle: t('knowledge.fillRun.tokensTotal', { total: exact(total) }),
    badges: [
      ...(estimated ? [t('knowledge.fillRun.tokensEstimated')] : []),
      ...(incomplete ? [t('knowledge.fillRun.tokensIncomplete')] : []),
    ],
    segments,
    estimated,
    summaryLabel: t('knowledge.fillRun.tokensSummary', {
      input: exact(usage.input), output: exact(usage.output), cacheWrite: exact(usage.cacheWrite), cacheRead: exact(usage.cacheRead), total: exact(total),
    }),
  };
}

/** A final run's ending as the reader reads it: day, month, hour and minute, never a second year line. */
function shortMoment(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 16).replace('T', ', ');
  return new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
}

/** One line of the run journal: what happened, and for a failure the cause's own words, the next action and the row. */
interface JournalLine {
  readonly at: string;
  readonly text: string;
  /** A failure's own text with its file and line, the next action's class, and the logs page narrowed to its row. */
  readonly cause: { readonly text: string; readonly next: RunCause; readonly link: string } | null;
  /** How many events of one kind and group the line stands for: a run that retries four times says so once. */
  readonly times: number;
}

/**
 * A failure's own cause, as the event's summary states it: the innermost `file:line: …` a person can act on (the
 * plugin's message, not the engine's sentence around it), and the event's whole text when it names no place.
 */
export function causeTextOf(summary: string): string {
  let fromAt = 0;
  for (let at = 0; at < summary.length; at += 1) {
    if (at !== 0 && summary[at]!.trim() !== '') continue;
    const start = summary[at]!.trim() === '' ? at + 1 : at;
    let colon = start;
    while (colon < summary.length && summary[colon] !== ':' && summary[colon]!.trim() !== '') colon += 1;
    if (summary[colon] !== ':') continue;
    const file = summary.slice(start, colon);
    const dot = file.lastIndexOf('.');
    const extension = file.slice(dot + 1);
    if (dot < 0 || extension === '' || [...extension].some((character) =>
      !((character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9')))) continue;
    let end = colon + 1;
    while (end < summary.length && summary[end]! >= '0' && summary[end]! <= '9') end += 1;
    if (end === colon + 1 || summary.slice(end, end + 2) !== ': ') continue;
    fromAt = at + (summary[at] === ' ' ? 1 : 0);
    at = end + 1;
  }
  const from = summary.slice(fromAt);
  // The engine's own retry tail is bookkeeping, not the cause. Like the original suffix match, a tail ends at no
  // intervening line terminator; whitespace between the semicolon and the opening may itself span lines.
  let text = from;
  for (let at = from.indexOf(';'); at >= 0; at = from.indexOf(';', at + 1)) {
    let opening = at + 1;
    while (opening < from.length && from[opening]!.trim() === '') opening += 1;
    if (!from.slice(opening, opening + 'the attempt is retried'.length).replaceAll('ſ', 's').replaceAll('K', 'k').toLowerCase().startsWith('the attempt is retried')) continue;
    const tail = from.slice(opening + 'the attempt is retried'.length);
    if ([...tail].some((character) => '\n\r\u2028\u2029'.includes(character))) continue;
    text = from.slice(0, at);
    break;
  }
  return text.length <= 300 ? text : `${text.slice(0, 300)}…`;
}

/**
 * The run's journal as a person reads it (madarch-64o5.88, part 3): the key transitions of the run and its work per kind,
 * never the engine's own sentences. A run of the same event type and group in a row is one line with its count, and every
 * failure carries its cause and the next action in words — the raw summary stays in the detailed logs, which the page links.
 */
function journalLines(run: FillRunDetail, groups: readonly FillRunGroup[], labelOf: (kind: string) => string | undefined, pluginName: (name: string) => string | undefined, t: TFunction, language: string): JournalLine[] {
  const runId = run.runId;
  const lines: JournalLine[] = [];

  for (const event of run.events.slice(-200)) {
    const word = EVENT_WORDS[event.type];
    // A unit being planned is the run's bookkeeping, not a transition a person reads: the journal keeps the work.
    if (word === undefined || word === 'unitPlanned') continue;
    const parts = unitPartsOf(groups, event.unitId !== '' ? event.unitId : event.stage);
    let text: string;
    if (word.startsWith('unit') || word === 'stagePlanned' || word === 'foundNothing') {
      if (parts === undefined) continue;
      const kind = labelOf(parts.kind);
      if (kind === undefined) continue;
      text = t(`knowledge.fillRun.event.${word}`, { kind, plugin: pluginName(parts.plugin) ?? parts.plugin });
    } else {
      text = t(`knowledge.fillRun.event.${word}`);
    }
    // A failure's own words are a cause a person acts on. A block is not a failure: the line already says the unit waits
    // for a dependency, and the sentence naming the producer belongs to that unit's secondary layer (ADR 0042, U1).
    const failure = word === 'unitFailed' || word === 'unitRetried' || word === 'failed';
    const cause = failure ? {
      text: causeTextOf(event.summary),
      // The class is read from the failure's own words, never from the unit id, whose stage name is an engine word.
      next: runCauseOf(causeTextOf(event.summary)),
      // The row a failure states is found by the unit's own name and the error level; the page opens on it.
      link: logsAddress(runId, { ...(event.unitId === '' ? {} : { q: event.unitId }), level: 'error' }),
    } : null;
    const last = lines[lines.length - 1];
    // A repeat of the same line is the same line: the count is what a reader needs, not four identical rows.
    if (last !== undefined && last.text === text) {
      lines[lines.length - 1] = { ...last, at: event.at, times: last.times + 1, cause: last.cause ?? cause };
      continue;
    }
    lines.push({ at: event.at, text, cause, times: 1 });
  }
  return lines.map((line) => ({ ...line, at: new Date(line.at).toLocaleTimeString(language) }));
}

/** The newest event of a run as words, for the home's last-fill line (madarch-64o5.133). */
export function latestEventWords(run: FillRunDetail, labelOf: (kind: string) => string | undefined, pluginName: (name: string) => string | undefined, t: TFunction): string | undefined {
  return journalLines(run, run.groups, labelOf, pluginName, t, 'en').at(-1)?.text;
}

/** One fill run. */
export function RunSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t, i18n } = useTranslation();
  const connection = useConnection();
  const language = context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en';
  const parameter = typeof context.section.params['runVariable'] === 'string' ? context.section.params['runVariable'] : 'run';
  const bound = context.variables[parameter];
  const runId = typeof bound === 'string' ? bound : '';
  const read = useCommandRead<{ run: FillRunDetail }>(`fill-run:${runId}`, (signal) => readFillRun(context.base, runId, signal), runId !== '');
  const run = read.data?.run ?? null;
  const orderKey = planKindsOf(run).join(',');
  const plan = useCommandRead<{ plan: FillPlanView }>(`run-plan-labels:${orderKey}`, (signal) => fetchFillPlan(context.base, planKindsOf(run), false, signal), run !== null && orderKey !== '');
  const awaitingTrace = run?.final === true && run.traceSealed === false;
  useChangeStream(context.base, notice => {
    if (noticeMoves(notice, 'catalogue') || ((run?.final !== true || awaitingTrace) && noticeMoves(notice, 'run', 'fact'))) read.reload();
  });
  const traceRetries = useRef(0);
  useEffect(() => {
    if (!awaitingTrace) {
      traceRetries.current = 0;
      return;
    }
    if (traceRetries.current >= 10) return;
    const timer = setTimeout(() => {
      traceRetries.current += 1;
      read.reload();
    }, 300);
    return () => clearTimeout(timer);
  }, [awaitingTrace, read.data]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addTokens, setAddTokens] = useState('');
  const [finishing, setFinishing] = useState(false);
  const live = run !== null && LIVE.includes(run.phase);
  useEffect(() => {
    if (!live) return;
    // The elapsed line is the page's own clock: it ticks locally, and a commit — never a timer — is what reads the run
    // again (ALX-2181). Nobody polls the server while a fill writes.
    const timer = setInterval(() => { setNow(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, [live]);

  const catalogue = context.navigation?.kinds ?? [];
  const groups = context.navigation?.groups ?? [];
  const stop = run === null ? null : runStopOf(run);
  // The engine sentence a block recorded stays available, but only in the secondary layer: a reader's cause comes from the
  // producer's own completion, and the technical row is what a person opens when they want the machine's words.
  const waiting = run === null || stop === null || stop.waiting === undefined ? undefined : run.units.find((unit) => unit.unitId === stop.waiting);
  const pluginName = (name: string): string | undefined => {
    const labels = plan.data?.plan.plugins?.find((plugin) => plugin.name === name)?.labels;
    return labels?.[language] ?? labels?.['en'];
  };
  // A kind's name comes from the run's own plan first: a kind the sidebar leaves out still stands under its declared
  // name, and its key is the last resort only (ALX-3122).
  const labelOf = (kind: string): string | undefined => kindName(plan.data?.plan, context.navigation, kind, language);
  // The plan declares which plugins run an agent, so the page names the producer that found nothing as it is.
  const agentOf = (plugin: string): boolean => plan.data?.plan.plugins?.find((one) => one.name === plugin)?.agent === true;
  const groupLabelOf = (kind: string): string | undefined => {
    const held = catalogue.find((one) => one.kind === kind);
    if (held?.group === null || held?.group === undefined) return undefined;
    const group = groups.find((one) => one.name === held.group);
    return group?.labels[language] ?? group?.labels['en'] ?? held.group;
  };
  const names = (run?.order ?? run?.selected ?? []).map((kind) => labelOf(kind)).filter((label): label is string => label !== undefined);
  const lines = run === null ? [] : journalLines(run, run.groups, labelOf, pluginName, t, language);

  const act = (action: 'pause' | 'stop'): void => {
    if (connection.offline || run === null) return;
    setBusy(true);
    setFailure(null);
    const work = action === 'pause' ? pauseFillRun(context.base, run.runId) : stopFillRun(context.base, run.runId);
    work.then(
      () => { setBusy(false); setConfirming(false); read.reload(); },
      (error: unknown) => { setBusy(false); setFailure(isOffline(error) ? null : error instanceof Error ? error.message : String(error)); },
    );
  };

  /**
   * «Добавить бюджет и продолжить»: the page names the amount it adds and the revision it was read at, so a duplicate press
   * adds nothing (owner's decision, 2026-11-30). A refused amount — one that does not stand above what the run has spent —
   * is the server's own words, shown where the press stood.
   */
  const addBudget = (): void => {
    if (connection.offline || run === null) return;
    const amount = Number(addTokens.trim());
    if (!Number.isSafeInteger(amount) || amount < 1) { setFailure(t('knowledge.fillRun.addBudgetInvalid')); return; }
    setBusy(true);
    setFailure(null);
    resumeFillRun(context.base, run.runId, { addTokens: amount, ...(run.revision === undefined ? {} : { revision: run.revision }) }).then(
      () => { setBusy(false); setAdding(false); setAddTokens(''); read.reload(); },
      (error: unknown) => { setBusy(false); setFailure(isOffline(error) ? null : error instanceof Error ? error.message : String(error)); },
    );
  };

  /** «Завершить с тем, что собрано»: the same run ends as partial, and everything it published stays. */
  const finishPartial = (): void => {
    if (connection.offline || run === null) return;
    setBusy(true);
    setFailure(null);
    finishFillRunPartial(context.base, run.runId).then(
      () => { setBusy(false); setFinishing(false); read.reload(); },
      (error: unknown) => { setBusy(false); setFailure(isOffline(error) ? null : error instanceof Error ? error.message : String(error)); },
    );
  };

  if (runId === '') return <Alert variant="problem" data-testid="fill-run-missing"><AlertDescription>{t('knowledge.fillRun.noRun')}</AlertDescription></Alert>;
  if (read.error !== null && run === null) return <Alert variant="problem" data-testid="fill-run-error"><AlertDescription>{read.error}</AlertDescription></Alert>;
  if (run === null) return <Skeleton shape="wide-block" data-testid="fill-run-loading" />;

  const steps = run.steps ?? [];
  const started = new Date(run.startedAt);
  const elapsed = live ? Math.max(run.elapsedMs, now - started.getTime()) : run.elapsedMs;
  const terminal = run.final || ['succeeded', 'partial', 'failed', 'stopped'].includes(run.phase);
  const refusedBeforeExecution = run.phase === 'failed' && run.units.length === 0 ? run.message?.trim() : undefined;
  const emptyWords = t(terminal ? 'knowledge.fillRun.noUnits' : 'knowledge.fillRun.planning');
  // The run's own headline is what it wrote in entities, never the engine's work units (madarch-64o5.106).
  const resultWords = run.units.length === 0 && run.phase !== 'failed' && run.phase !== 'stopped' ? emptyWords
    : terminal ? runResultWords(run, agentOf, labelOf, t) : t('knowledge.fillRun.active');
  const agentUsage = run.agentUsage;
  // The run's spend as the kit's segmented bar draws it (ALX-3474): a report keeps its four categories, an estimate wears
  // its badge, and a run whose turns reported nothing says so instead of showing an empty bar.
  const tokens = tokenBar({
    usage: agentUsage === null || agentUsage.accuracy === 'unknown' ? null : {
      input: agentUsage.inputTokens, output: agentUsage.outputTokens, cacheWrite: agentUsage.cachedWriteTokens, cacheRead: agentUsage.cachedReadTokens,
    },
    total: agentUsage?.totalTokens ?? 0,
    estimated: agentUsage?.accuracy === 'estimated',
    incomplete: agentUsage?.incomplete ?? false,
  }, t, language);
  const finished = run.finishedAt === null ? null : shortMoment(run.finishedAt, language);
  const liveRun = run;
  // How the run ended, said from its producers' own records: an inapplicable search and a partial answer end a run
  // `succeeded`, so the explanation is built from the completions rather than from the phase (ADR 0042, U1).
  const stopWords = refusedBeforeExecution || (stop === null || stop.kind === 'none'
    ? null
    // A producer's own words say how it ended; where the run holds no completion for it, the page says that instead of
    // leaving a template with a hole in it.
    : stop.kind === 'token-cap' && run.tokenCap !== undefined && agentUsage !== null
      ? t('knowledge.fillRun.stop.tokenCap', { spent: formatExactNumber(agentUsage.totalTokens, language), limit: formatExactNumber(run.tokenCap, language) })
    : stop.wait?.cause === 'missing-parent'
      ? waitWords(stop.wait, labelOf, pluginName, t)
      : stop.producer === undefined && stop.kind === 'failed'
      ? t('knowledge.fillRun.stop.failed-no-completion')
      : stop.producer === undefined && stop.kind === 'dependency-blocked'
        ? t('knowledge.fillRun.stop.dependency-blocked-unnamed')
        : t(`knowledge.fillRun.stop.${stop.kind}`, {
          ...(stop.producer === undefined ? {} : { producer: producerWords(stop.producer, labelOf, pluginName, t), outcome: completionWords(stop.producer, t) }),
        }));
  // The producer that explains the end, named beside the sentence where the sentence does not name it itself.
  const stopAnswer = stop?.producer === undefined || stop.kind === 'dependency-blocked' ? null : (
    <Paragraph small data-testid="fill-run-stop-answer">{t('knowledge.fillRun.stopAnswer', { producer: producerWords(stop.producer, labelOf, pluginName, t), outcome: completionWords(stop.producer, t) })}</Paragraph>
  );
  const stopNext = refusedBeforeExecution || stop === null || stop.kind === 'none' ? null : t(`knowledge.fillRun.next.${STOP_NEXT[stop.kind]}`);
  // A producer's own reason, in the reader's words where the engine recorded a coded refusal (ALX-3148, item 5): the
  // sentence it carries names a local path and the closure's 64-character hash, so it stands behind the disclosure.
  const stopReason = stop?.producer === undefined || stop.producer.reason === undefined || stop.producer.reason.trim() === '' ? null : refusalReasonOf(stop.producer.reason, stop.producer.refusal, t);
  // The producer's rows are narrowed by the unit's own name and its section: two partitions of one producer are two rows.
  const stopProducer = stop?.producer === undefined ? null : (
    <Paragraph small space={{ top: 2 }}>
      <TextLink
        href={context.base + logsAddress(runId, { q: stop.producer.unitId })}
        onClick={(event) => { event.preventDefault(); context.open(logsAddress(runId, { q: stop.producer!.unitId })); }}
        data-testid="fill-run-stop-producer"
      >{t('knowledge.fillRun.stopProducerLink', { kind: labelOf(stop.producer.kind) ?? stop.producer.kind, plugin: pluginName(stop.producer.plugin) ?? stop.producer.plugin })}</TextLink>
    </Paragraph>
  );
  // The engine sentence a block recorded stays available, but only in the secondary layer: a reader's cause comes from the
  // producer's own completion, and the technical row is what a person opens when they want the machine's words.
  const stopTechnical = waiting?.blockedBecause === undefined ? null : (
    <Disclosure data-testid="fill-run-stop-technical">
      <DisclosureSummary>{t('knowledge.fillRun.technical')}</DisclosureSummary>
      <TechnicalText>{waiting.blockedBecause}</TechnicalText>
    </Disclosure>
  );
  // The questions this run's own agents opened stand on the run's page whether or not the run ended for a cause
  // (ALX-3472): a run that published its entities can still have asked a person something, so the card is the run's own
  // and never a part of the explanation. The agent's words are quoted as it wrote them, labelled as its own, and each
  // row links to the question, where the person can read or answer it.
  const projectedQuestionIds = new Set(steps.flatMap(step => (step.questions ?? []).map(question => question.id)));
  const otherQuestions = run.questions?.filter(question => question.answer !== null || !projectedQuestionIds.has(question.uid)) ?? [];
  const runQuestions = otherQuestions.length === 0 ? null : (
    <Card data-testid="fill-run-questions-card">
      <CardHeader>
        <CardTitle data-testid="fill-run-questions-title">{t('knowledge.fillRun.questions')}</CardTitle>
      </CardHeader>
      <CardContent>
        <Paragraph small tone="muted" data-testid="fill-run-questions-lead">{t('knowledge.fillRun.questionsLead')}</Paragraph>
        <PlainList flush data-testid="fill-run-question-list">
          {otherQuestions.map((question) => (
            <ListItem key={question.uid} small data-testid="fill-run-question" data-answered={question.answer === null ? 'no' : 'yes'}>
              <Metadata>{t('knowledge.fillRun.agentWords')}{t('common.separator')}</Metadata>
              <Text data-testid="fill-run-question-text">{t('common.quoted', { text: question.text })}</Text>{' '}
              <TextLink
                href={context.base + entityAddress(question.kind, question.uid)}
                {...follow(context.open, entityAddress(question.kind, question.uid))}
                data-testid="fill-run-question-link"
              >{t(question.answer === null ? 'knowledge.fillRun.answerQuestion' : 'knowledge.fillRun.openQuestion')}</TextLink>
              {question.answer === null ? null : <Paragraph small tone="muted" data-testid="fill-run-question-answer">{question.answer}</Paragraph>}
            </ListItem>
          ))}
        </PlainList>
      </CardContent>
    </Card>
  );

  const retryKinds = planKindsOf(run);
  const stopRetry = stop === null || !STOP_RETRY.includes(stop.kind) ? null : (
    <Button variant="default" size="sm" space={{ top: 2 }} data-testid="fill-run-retry" onClick={() => context.open(retryKinds.length > 0 ? prepareAddress(retryKinds) : '/p/catalogue?select=1')}>{t('knowledge.fillRun.next.retryAction')}</Button>
  );

  return (
    <Stack grid gap={6} data-testid="fill-run-page" data-state={run.state} data-phase={run.phase}>
      <Card>
        <CardHeader>
          <Stack row wrap align="center" gap={2} data-testid="fill-run-status" data-phase={run.phase}>
            <Badge variant={runPhaseFacet(run.phase)} status data-testid="fill-run-status-badge">{t(`knowledge.fillRun.status.${run.phase}`, { defaultValue: run.phase })}</Badge>
            {finished === null ? null : <Text small muted data-testid="fill-run-ended">{finished}{t('common.separator')}{t('knowledge.fillRun.duration', { seconds: seconds(elapsed) })}</Text>}
          </Stack>
          <CardTitle data-testid="fill-run-result-title">{resultWords}</CardTitle>
          {terminal && stop !== null && stopWords !== null && STOP_ALARMING.includes(stop.kind) && run.phase !== 'succeeded' ? (
            <Alert variant="problem" space={{ top: 2 }} data-testid="fill-run-final" data-phase={run.phase} data-stop={stop.kind}>
              <AlertTitle data-testid="fill-run-final-title">{t('knowledge.fillRun.attention')}</AlertTitle>
              <AlertDescription>
                <Paragraph data-testid="fill-run-stop">{stopWords}</Paragraph>
                {stopAnswer}
                {stopReason}
                {stopProducer}
                {stopNext === null ? null : <Paragraph>{stopNext}</Paragraph>}
                {stopTechnical}
                {stopRetry}
              </AlertDescription>
            </Alert>
          ) : null}
          {terminal && stop !== null && stopWords !== null && (!STOP_ALARMING.includes(stop.kind) || run.phase === 'succeeded') ? (
            <Stack grid gap={1} space={{ top: 2 }} data-testid="fill-run-note" data-phase={run.phase} data-stop={stop.kind}>
              <Paragraph data-testid="fill-run-stop">{stopWords}</Paragraph>
              {stopAnswer}
              {stopReason}
              {stopProducer}
              {stopNext === null ? null : <Paragraph small tone="muted">{stopNext}</Paragraph>}
              {stopRetry}
            </Stack>
          ) : null}
          {names.length === 0 ? null : <Paragraph small tone="muted" data-testid="fill-run-selection">{names.join(', ')}</Paragraph>}
        </CardHeader>
        <CardContent>
          {run.stepCounters === undefined ? null : <FillStepSummary steps={steps} counters={run.stepCounters} navigation={context} />}
          <Paragraph small space={{ top: 3 }} data-testid="fill-run-time">
            {t('knowledge.fillRun.elapsed', { seconds: seconds(elapsed) })}{terminal ? null : <>{t('common.separator')}{run.remainingMs === null ? t('knowledge.fillRun.remainingUnknown') : t('knowledge.fillRun.remaining', { seconds: seconds(run.remainingMs) })}</>}
          </Paragraph>
          <SegmentedBar {...tokens} space={{ top: 2, bottom: 2 }} data-testid="fill-run-tokens" />
          {agentUsage?.newTokens == null ? null : (
            <Paragraph small>{t('knowledge.fillRun.newTokens', { tokens: formatExactNumber(agentUsage.newTokens, language) })}</Paragraph>
          )}
          {(agentUsage?.cost ?? []).map(({ amount, currency }) => (
            <Paragraph key={currency} small>{t('knowledge.fillRun.reportedCost', { amount: new Intl.NumberFormat(language, { maximumFractionDigits: 6 }).format(amount), currency })}</Paragraph>
          ))}
          <Paragraph small data-testid="fill-run-records">{publishedFactsWords(t, run)}</Paragraph>
          {run.phase !== 'paused' ? null : (
            <Paragraph small data-testid="fill-run-paused-reason">
              {run.pauseReason === undefined
                ? t('knowledge.fillRun.pausedByPerson')
                : run.pauseAfterTokens === undefined || run.pauseReason.startsWith('Run token overrun:')
                  ? run.pauseReason
                  : t('knowledge.fillRun.pausedByBudget', { tokens: run.pauseAfterTokens })}
            </Paragraph>
          )}
          <Stack row wrap gap={2} space={{ top: 4 }}>
            {run.phase === 'running' ? (
              <OfflineAction offline={connection.offline}>
                <Button variant="default" size="default" disabled={connection.offline || busy} disabledReason={connection.offline ? t('connection.actionsDisabled') : t('common.actionInProgress')} onClick={() => act('pause')} data-testid="run-pause">{t('knowledge.fillPage.pause')}</Button>
              </OfflineAction>
            ) : null}
            {run.phase === 'paused' ? (
              <OfflineAction offline={connection.offline}>
                <Button variant="default" size="default" disabled={connection.offline || busy} disabledReason={connection.offline ? t('connection.actionsDisabled') : t('common.actionInProgress')} onClick={() => setAdding(true)} data-testid="run-add-budget">{t('knowledge.fillRun.addBudget')}</Button>
              </OfflineAction>
            ) : null}
            {run.phase === 'paused' ? (
              <OfflineAction offline={connection.offline}>
                <Button size="default" disabled={connection.offline || busy} disabledReason={connection.offline ? t('connection.actionsDisabled') : t('common.actionInProgress')} onClick={() => setFinishing(true)} data-testid="run-finish-partial">{t('knowledge.fillRun.finishPartial')}</Button>
              </OfflineAction>
            ) : null}
            {STOPPABLE.includes(run.phase) ? (
              <OfflineAction offline={connection.offline}>
                <Button size="default" disabled={connection.offline || busy || run.state === 'cancelling'} disabledReason={connection.offline ? t('connection.actionsDisabled') : run.state === 'cancelling' ? t('knowledge.fillPage.runStates.cancelling') : t('common.actionInProgress')} onClick={() => setConfirming(true)} data-testid="run-stop">{t('knowledge.fillPage.stop')}</Button>
              </OfflineAction>
            ) : null}
          </Stack>
          {failure === null ? null : <Paragraph role="alert" small space={{ top: 2 }}>{failure}</Paragraph>}
        </CardContent>
      </Card>

      {read.error === null ? null : <Alert variant="problem"><AlertDescription>{read.error}</AlertDescription></Alert>}

      {steps.length > 0 ? (
        <Card data-testid="fill-run-plan">
          <CardHeader><CardTitle>{t('fillSteps.title')}</CardTitle></CardHeader>
          <CardContent><FillSteps key={runId} steps={steps} navigation={context} kindName={labelOf} pluginName={pluginName} runId={runId} /></CardContent>
        </Card>
      ) : null}

      {steps.length === 0 ? (
      <Card data-testid="fill-run-groups">
        <CardHeader><CardTitle>{t('knowledge.fillRun.resultTitle')}</CardTitle></CardHeader>
        <CardContent>
          <PlainList flush>
            {liveRun.groups.filter((group) => group.total > 0).map((group) => {
              const kind = labelOf(group.kind);
              if (kind === undefined) return null;
              const area = groupLabelOf(group.kind);
              const result = groupResultOf(liveRun, group, agentOf);
              // A group's own phase decides whether it is settled: a kind that failed, was skipped, was stopped or was
              // cancelled ended even while the run itself goes on with another branch, and a run that has not finished
              // is no reason to draw a live bar for work that is over (ALX-3448, item 4).
              const settled = group.state === 'published' || GROUP_SETTLED.includes(group.phase) || terminal;
              const words = groupResultWords(result, kind, t);
              const because = groupCauseWords(result, t);
              // A row states its own status on the line that names the kind, and holds one line under it at most (ALX-3435):
              // a kind the run is working on carries the bar and the done-of-total counter of its own work, a settled kind
              // states what it wrote in words, and a kind that wrote nothing keeps a compact status and no bar at all.
              const working = !settled;
              const waits = group.phase === 'waiting' || group.phase === 'queued';
              const broken = group.phase === 'failed';
              const ended = group.phase === 'skipped' || group.phase === 'cancelled' || group.phase === 'stopped';
              const wrote = result.created > 0 || result.updated > 0;
              const unchanged = result.outcome === 'unchanged';
              const phase = t(`knowledge.fillRun.phase.${group.phase}`, { defaultValue: group.phase });
              return (
                <ListItem key={`${group.kind}:${group.plugin}`} variant="divided" density="roomy" data-testid="fill-run-group" data-created={result.created} data-updated={result.updated} data-state={working ? 'working' : 'settled'}>
                  {/* Text, never Paragraph: the page's `main p` margin is what glued a row's bar to the kind below it. */}
                  <Stack grid gap={1.5}>
                    <Stack row wrap align="baseline" justify="between" gap={2} data-testid="fill-run-group-head">
                      <Stack row wrap align="baseline" shrinkable>
                        {area === undefined || area === kind ? null : <Text muted>{area}{t('common.separator')}</Text>}
                        <Text emphasis>{kind}</Text>
                        <Text muted>{t('common.separator')}</Text>
                        {pluginName(group.plugin) === undefined ? <InlineCode>{group.plugin}</InlineCode> : <Text muted>{pluginName(group.plugin)}</Text>}
                      </Stack>
                      {working && !waits ? (
                        <Text small secondary fixed tabular data-testid="fill-run-group-status">
                          {t('knowledge.fillRun.groupCount', { done: group.done, total: group.total })}
                        </Text>
                      ) : waits || broken || ended ? (
                        broken
                          ? <Badge variant="solid" data-testid="fill-run-group-status">{phase}</Badge>
                          : ended ? <Badge variant="outline" data-testid="fill-run-group-status">{phase}</Badge> : <Text small muted fixed data-testid="fill-run-group-status">{phase}</Text>
                      ) : (
                        // The mark and the word share one line: the ink's own tone for a write, the quiet one for a step
                        // that wrote nothing.
                        <Text small fixed muted={!wrote} data-testid="fill-run-group-status">
                          {wrote || unchanged ? <CheckIcon size={14} aria-hidden="true" /> : <MinusIcon size={14} aria-hidden="true" />}
                          {' '}
                          <Text small secondary={wrote} muted={!wrote}>{t('knowledge.fillRun.phase.done')}</Text>
                        </Text>
                      )}
                    </Stack>
                    {working && !waits ? (
                      group.total > 0 ? (
                        <Progress thin value={group.done === 0 ? null : group.done} max={group.total} aria-label={kind} data-testid="fill-run-group-progress" />
                      ) : null
                    ) : waits || broken || ended || words === null ? null : (
                      <Text small emphasis={wrote} muted={!wrote} data-testid="fill-run-group-result">{words}</Text>
                    )}
                    {because === null ? null : <Text small muted data-testid="fill-run-group-cause">{because}</Text>}
                  </Stack>
                </ListItem>
              );
            })}
          </PlainList>
          {terminal && liveRun.units.some((unit) => unit.phase === 'failed' || unit.phase === 'skipped' || unit.status === 'blocked') ? (
            <PlainList flush space={{ top: 3 }} data-testid="fill-run-units">
              {liveRun.units.filter((unit) => unit.phase === 'failed' || unit.phase === 'skipped' || unit.status === 'blocked').map((unit) => {
                const group = groupOf(liveRun.groups, unit.unitId);
                const unitKind = group === undefined ? undefined : labelOf(group.kind);
                const unitPlugin = group === undefined ? undefined : pluginName(group.plugin) ?? group.plugin;
                const words = unitKind === undefined ? undefined : `${unitKind}${unitPlugin === undefined ? '' : ` · ${unitPlugin}`}`;
                // A skip names the unit whose failure left this one unstarted, as the projection resolved it.
                const failedUnit = unit.wait?.cause !== 'failed-unit' || unit.wait.unitId === undefined
                  ? undefined
                  : `${labelOf(unit.wait.completion?.kind ?? '') ?? unit.wait.unitId}${unit.wait.completion === undefined ? '' : ` · ${pluginName(unit.wait.completion.plugin) ?? unit.wait.completion.plugin}`}`;
                const because = unit.phase !== 'skipped'
                  ? null
                  : unit.wait !== undefined && unit.wait.cause !== 'failed-unit'
                    // A generation the run left unstarted because its producer answered for an earlier run states that
                    // producer's own result in the wait paragraph below, never a bare «запуск завершился» (ALX-3959).
                    ? null
                    : failedUnit === undefined ? t('knowledge.fillRun.phase.skippedBecauseRunEnded') : t('knowledge.fillRun.phase.skippedBecause', { unit: failedUnit });
                // The questions the waiting producer generation asked: an inherited generation's question belongs to the
                // earlier run, and its row is where a person answers it (ALX-3959).
                const asked = unit.wait?.questions ?? [];
                return (
                  <ListItem key={`${unit.unitId}@${String(unit.generation)}:${unit.scope}`} small data-testid="fill-run-unit" data-phase={unit.phase}>
                    {t(`knowledge.fillRun.phase.${unit.phase}`, { defaultValue: unit.phase })}{words === undefined ? null : ` · ${words}`}
                    {because === null ? null : ` — ${because}`}
                    {unit.wait === undefined ? null : (
                      <Paragraph small tone="muted" data-testid="fill-run-unit-waits">
                        {waitWords(unit.wait, labelOf, pluginName, t)}
                        {unit.wait.completion?.reason === undefined || unit.wait.completion.reason.trim() === '' ? null : <> {inlineReasonOf(unit.wait.completion.reason, unit.wait.completion.refusal, t)}</>}
                      </Paragraph>
                    )}
                    {unit.wait?.completion?.reused !== true ? null : (
                      <Paragraph small tone="muted" data-testid="fill-run-unit-reused">
                        {unit.wait.completion.producedIn === undefined
                          ? t('knowledge.fillRun.waitReusedAnon')
                          : t('knowledge.fillRun.waitReused', { run: unit.wait.completion.producedIn })}
                      </Paragraph>
                    )}
                    {unit.wait === undefined || asked.length > 0 || unit.wait.completion?.reused !== true ? null : (
                      // An inherited generation whose attempts hold no question says so: silence would read as «nothing
                      // was asked» when the record was simply not kept (ALX-3959).
                      <Paragraph small tone="muted" data-testid="fill-run-unit-question-missing">{t('knowledge.fillRun.questionNotRecorded')}</Paragraph>
                    )}
                    {asked.map((question) => {
                      // The question's own page, the address the Problems listing itself links to: the reader reaches
                      // the question that was asked, not a list they then have to search (ALX-3959, ALX-3472). The
                      // question's own words stand beside the link, so several questions of one generation are told apart
                      // instead of reading as the same link several times (the review of ALX-3959, finding 5).
                      const href = entityAddress(question.kind, question.uid);
                      return (
                        <Paragraph small key={question.uid} data-testid="fill-run-unit-question">
                          <Text data-testid="fill-run-unit-question-text">{t('common.quoted', { text: question.text })}</Text>{' '}
                          <TextLink
                            href={context.base + href}
                            onClick={(event) => { event.preventDefault(); context.open(href); }}
                            data-testid="fill-run-unit-question-link"
                          >{t(question.answer === null ? 'knowledge.fillRun.answerQuestion' : 'knowledge.fillRun.openQuestion')}</TextLink>
                        </Paragraph>
                      );
                    })}
                    {unit.wait?.unitId === undefined ? null : (
                      <Paragraph small>
                        <TextLink
                          href={context.base + logsAddress(runId, { q: unit.wait.unitId })}
                          onClick={(event) => { event.preventDefault(); context.open(logsAddress(runId, { q: unit.wait!.unitId! })); }}
                          data-testid="fill-run-unit-producer"
                        >{unit.wait.completion === undefined
                          ? t('knowledge.fillRun.unitRows', { unit: unit.wait.unitId })
                          : t('knowledge.fillRun.stopProducerLink', { kind: labelOf(unit.wait.completion.kind) ?? unit.wait.completion.kind, plugin: pluginName(unit.wait.completion.plugin) ?? unit.wait.completion.plugin })}</TextLink>
                      </Paragraph>
                    )}
                    {unit.blockedBecause === undefined ? null : (
                      <Disclosure data-testid="fill-run-unit-technical">
                        <DisclosureSummary>{t('knowledge.fillRun.technical')}</DisclosureSummary>
                        <TechnicalText>{unit.blockedBecause}</TechnicalText>
                      </Disclosure>
                    )}
                  </ListItem>
                );
              })}
            </PlainList>
          ) : null}
        </CardContent>
      </Card>
      ) : null}
      {runQuestions}

      {liveRun.agentExchanges === undefined ? null : (
        <Card data-testid="fill-run-agents">
          <CardHeader><CardTitle>{t('knowledge.fillRun.agents.title')}</CardTitle></CardHeader>
          <CardContent>
            {liveRun.agentExchanges.length === 0
              // A run that is still going has saved no exchange yet — the exchange is written when the agent's call returns —
              // so the card says the exchange is coming, never that the run held no agent work (ALX-3122).
              ? <Paragraph small tone="muted">{t(live ? 'knowledge.fillRun.agents.waiting' : 'knowledge.fillRun.agents.empty')}</Paragraph>
              : (
              <PlainList flush>
                {liveRun.agentExchanges.map((exchange) => {
                  const colon = exchange.unit.indexOf(':');
                  const plugin = colon < 0 ? exchange.unit : exchange.unit.slice(0, colon);
                  const heldKind = (colon < 0 ? '' : exchange.unit.slice(colon + 1)).split('@')[0] ?? '';
                  const kind = labelOf(heldKind) ?? heldKind;
                  const usage = exchange.usage;
                  const answered = exchange.returned === null ? null : exchange.returned.text;
                  return (
                    <ListItem key={JSON.stringify([exchange.unit, exchange.generation, exchange.attempt])} space={{ bottom: 3 }} data-testid="agent-unit">
                      <Disclosure data-testid="agent-details">
                        <DisclosureSummary data-testid="agent-summary">
                          {kind} · {pluginName(plugin) ?? plugin} · {t(`knowledge.fillRun.agents.state.${exchange.state}`, { defaultValue: exchange.state })} · {t('knowledge.fillRun.agents.details')}
                        </DisclosureSummary>
                        <Stack grid gap={3} space={{ top: 2 }}>
                          <Metadata data-testid="agent-facts">
                            {t('knowledge.fillRun.agents.model', { model: exchange.model ?? '—' })} · {t('knowledge.fillRun.agents.agent', { agent: exchange.agent })} · {t('knowledge.fillRun.agents.time', { seconds: seconds(exchange.durationMs) })}
                          </Metadata>
                          <Stack grid gap={1}>
                            <Text emphasis>{t('knowledge.fillRun.agents.given')}</Text>
                            {exchange.given.filesTotal > 0 ? <Metadata>{t('knowledge.fillRun.agents.givenFiles', { count: exchange.given.filesTotal })}</Metadata> : null}
                            <TechnicalText data-testid="agent-prompt">{exchange.given.prompt}</TechnicalText>
                            {exchange.given.cut ? <Metadata>{t('knowledge.fillRun.agents.cut')} · {t('knowledge.fillRun.agents.bytes', { count: exchange.given.bytes })}</Metadata> : null}
                          </Stack>
                          <Stack grid gap={1}>
                            <Text emphasis>{t('knowledge.fillRun.agents.opened', { count: exchange.opened.length })}</Text>
                            {exchange.opened.length === 0 ? <Paragraph small tone="muted">{t('knowledge.fillRun.agents.openedEmpty')}</Paragraph> : (
                              <PlainList flush data-testid="agent-opened">
                                {exchange.opened.map((open, at) => (
                                  <ListItem key={`${String(at)}:${open.repository ?? ''}/${open.path ?? ''}/${open.graph?.kind ?? ''}`} small>
                                    {open.repository !== undefined && open.path !== undefined ? (
                                      <TextLink href={`${context.base}/api/source?${new URLSearchParams({ repo: open.repository, path: open.path }).toString()}`}>{`${open.repository}: ${open.path}`}</TextLink>
                                    ) : (
                                      <TechnicalText data-testid="agent-read">{`${open.graph?.kind ?? ''} ${open.graph?.label ?? open.graph?.key ?? ''}.${open.graph?.field ?? ''}`}</TechnicalText>
                                    )}
                                    <Metadata>{open.line === undefined ? '' : ` · ${t('knowledge.fillRun.agents.line', { line: open.line })}`} · {t('knowledge.fillRun.agents.bytes', { count: open.bytes })}</Metadata>
                                  </ListItem>
                                ))}
                              </PlainList>
                            )}
                            {exchange.openedDropped === 0 ? null : <Metadata>{t('knowledge.fillRun.agents.openedDropped', { count: exchange.openedDropped })}</Metadata>}
                          </Stack>
                          <Stack grid gap={1}>
                            <Text emphasis>{t('knowledge.fillRun.agents.steps')}</Text>
                            {exchange.steps.length === 0 ? <Paragraph small tone="muted">{t('knowledge.fillRun.agents.stepsEmpty')}</Paragraph> : (
                              <PlainList flush data-testid="agent-steps">
                                {exchange.steps.map((step, at) => (
                                  <ListItem key={`${String(at)}:${step.at}`} small space={{ bottom: 2 }}>
                                    <Metadata>{new Date(step.at).toLocaleTimeString(language)} · {t(`knowledge.fillRun.agents.step.${step.kind}`, { defaultValue: step.sessionUpdate })}</Metadata>
                                    {step.title === undefined ? null : <Text> · {step.title}</Text>}
                                    {step.status === undefined ? null : <Metadata> · {step.status}</Metadata>}
                                    {step.path === undefined ? null : <Metadata> · <InlineCode>{step.path}</InlineCode></Metadata>}
                                    {step.text === undefined ? null : <TechnicalText>{step.text}</TechnicalText>}
                                    {step.detail === undefined ? null : <TechnicalText>{step.detail}</TechnicalText>}
                                  </ListItem>
                                ))}
                              </PlainList>
                            )}
                            {exchange.stepsDropped === 0 ? null : <Metadata>{t('knowledge.fillRun.agents.stepsDropped', { count: exchange.stepsDropped })}</Metadata>}
                          </Stack>
                          <Stack grid gap={1}>
                            <Text emphasis>{t('knowledge.fillRun.agents.returned')}</Text>
                            {answered === null ? <Paragraph small tone="muted">{t('knowledge.fillRun.agents.returnedMissing')}</Paragraph>
                              : answered.trim() === '' ? <Paragraph small tone="muted">{t('knowledge.fillRun.agents.returnedEmpty')}</Paragraph>
                                : <TechnicalText data-testid="agent-answer">{answered}</TechnicalText>}
                            {exchange.returned !== null && exchange.returned.cut ? <Metadata>{t('knowledge.fillRun.agents.cut')} · {t('knowledge.fillRun.agents.bytes', { count: exchange.returned.bytes })}</Metadata> : null}
                          </Stack>
                          <Stack grid gap={1} data-testid="agent-tokens">
                            <SegmentedBar
                              {...tokenBar({
                                usage: usage === null || !usage.reported ? null : {
                                  input: usage.inputTokens ?? 0, output: usage.outputTokens ?? 0, cacheWrite: usage.cachedWriteTokens ?? 0, cacheRead: usage.cachedReadTokens ?? 0,
                                },
                                total: usage?.totalTokens ?? 0,
                              }, t, language)}
                              space={{ top: 1 }}
                              data-testid="agent-tokens-bar"
                            />
                            {usage?.context === undefined ? null : <Metadata>{t('knowledge.fillRun.agents.context', { used: usage.context.used, size: usage.context.size })}</Metadata>}
                          </Stack>
                          {exchange.failure === null ? null : <Paragraph small data-testid="agent-failure">{t('knowledge.fillRun.agents.failure')}: {exchange.failure}</Paragraph>}
                          <Disclosure data-testid="agent-raw">
                            <DisclosureSummary>{t('knowledge.fillRun.agents.raw')}</DisclosureSummary>
                            <TechnicalText>{JSON.stringify(exchange, null, 2)}</TechnicalText>
                          </Disclosure>
                        </Stack>
                      </Disclosure>
                    </ListItem>
                  );
                })}
              </PlainList>
            )}
          </CardContent>
        </Card>
      )}

      <Card data-testid="fill-run-journal">
        <CardHeader><CardTitle>{t('knowledge.fillRun.log')}</CardTitle></CardHeader>
        <CardContent>
          {lines.length === 0 ? <Paragraph small tone="muted">{t('knowledge.fillRun.logEmpty')}</Paragraph> : (
            <PlainList flush>
              {lines.map((line, at) => (
                <ListItem key={`${String(at)}:${line.at}`} small space={{ bottom: 2 }} data-testid="fill-run-journal-line">
                  <Metadata>{line.at} · </Metadata>{line.text}{line.times > 1 ? ` ×${String(line.times)}` : ''}
                  {line.cause === null ? null : (
                    <Stack grid gap={1} space={{ top: 1 }} data-testid="fill-run-journal-cause">
                      <TechnicalText>{line.cause.text}</TechnicalText>
                      <Metadata>{t(`knowledge.fillRun.next.${line.cause.next}`)} <TextLink href={context.base + line.cause.link} onClick={(event) => { event.preventDefault(); context.open(line.cause!.link); }} data-testid="fill-run-and-logs">{t('knowledge.fillRun.logRow')}</TextLink></Metadata>
                    </Stack>
                  )}
                </ListItem>
              ))}
            </PlainList>
          )}
          {liveRun.summary === undefined || liveRun.summary.steps.length === 0 ? null : (
            <Stack grid gap={1} space={{ top: 3 }} data-testid="fill-run-stage-times">
              <Text emphasis>{t('knowledge.fillRun.stageTimes')}</Text>
              {liveRun.summary.steps.map((step) => (
                <Metadata key={step.step}>{t(`knowledge.fillRun.stage.${step.step}`, { defaultValue: t('knowledge.fillRun.stageOther') })} · {t('knowledge.fillRun.agents.time', { seconds: seconds(step.wallMs) })}</Metadata>
              ))}
            </Stack>
          )}
        </CardContent>
      </Card>
      <InlineGroup flush>
          <TextLink href={context.base + logsAddress(runId)} onClick={(event) => { event.preventDefault(); context.open(logsAddress(runId)); }} data-testid="fill-run-logs-link">{t('knowledge.fillRun.logsLink')}</TextLink>
          {/*
            The trace is the run's technical record, and the source menu's «Все» leaves it out on purpose (ALX-3959): the
            run names it here, so a reader who needs the machine's spans reaches them in one press rather than concluding
            the run kept no trace.
          */}
          <TextLink href={context.base + logsAddress(runId, { source: 'trace' })} onClick={(event) => { event.preventDefault(); context.open(logsAddress(runId, { source: 'trace' })); }} data-testid="fill-run-trace-link">{t('knowledge.fillRun.traceLink')}</TextLink>
      </InlineGroup>

      <Paragraph><TextLink href={context.base + RUNS_PAGE} onClick={(event) => { event.preventDefault(); context.open(RUNS_PAGE); }}>{t('runs.back')}</TextLink></Paragraph>

      <Dialog open={adding} onOpenChange={(open) => { if (!busy) setAdding(open); }}>
        <DialogContent data-testid="resume-dialog" closeLabel={t('knowledge.fillRun.addBudgetCancel')} closeDisabledReason={busy ? t('common.actionInProgress') : null}>
          <DialogHeader><DialogTitle>{t('knowledge.fillRun.addBudgetTitle')}</DialogTitle></DialogHeader>
          <DialogBody>
            <DialogDescription>{t('knowledge.fillRun.addBudgetWords')}</DialogDescription>
            <FieldLabel>{t('knowledge.fillRun.addBudgetAmount')}
              <Input type="number" min={1} step={1} value={addTokens} disabled={busy} onInput={(event) => setAddTokens(event.currentTarget.value)} data-testid="resume-amount" />
            </FieldLabel>
          </DialogBody>
          <DialogFooter>
            <Button variant="default" size="default" disabled={connection.offline || busy} disabledReason={connection.offline ? t('connection.actionsDisabled') : t('common.actionInProgress')} onClick={addBudget} data-testid="resume-confirm">{t('knowledge.fillRun.addBudgetConfirm')}</Button>
            <Button size="default" disabled={busy} disabledReason={t('common.actionInProgress')} onClick={() => setAdding(false)}>{t('knowledge.fillRun.addBudgetCancel')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={finishing} onOpenChange={(open) => { if (!busy) setFinishing(open); }}>
        <DialogContent data-testid="partial-dialog" closeLabel={t('knowledge.fillRun.finishPartialCancel')} closeDisabledReason={busy ? t('common.actionInProgress') : null}>
          <DialogHeader><DialogTitle>{t('knowledge.fillRun.finishPartialTitle')}</DialogTitle></DialogHeader>
          <DialogBody><DialogDescription>{t('knowledge.fillRun.finishPartialWords')}</DialogDescription></DialogBody>
          <DialogFooter>
            <Button variant="default" size="default" disabled={connection.offline || busy} disabledReason={connection.offline ? t('connection.actionsDisabled') : t('common.actionInProgress')} onClick={finishPartial} data-testid="partial-confirm">{t('knowledge.fillRun.finishPartialConfirm')}</Button>
            <Button size="default" disabled={busy} disabledReason={t('common.actionInProgress')} onClick={() => setFinishing(false)}>{t('knowledge.fillRun.finishPartialCancel')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirming} onOpenChange={(open) => { if (!busy) setConfirming(open); }}>
        <DialogContent data-testid="stop-dialog" closeLabel={t('knowledge.fillPage.stopCancel')} closeDisabledReason={busy ? t('common.actionInProgress') : null}>
          <DialogHeader><DialogTitle>{t('knowledge.fillPage.stopTitle')}</DialogTitle></DialogHeader>
          <DialogBody><DialogDescription>{t('knowledge.fillRun.stopWords')}</DialogDescription></DialogBody>
          <DialogFooter>
            <Button variant="default" size="default" disabled={connection.offline || busy} disabledReason={connection.offline ? t('connection.actionsDisabled') : t('common.actionInProgress')} onClick={() => act('stop')} data-testid="stop-confirm">{t('knowledge.fillPage.stopConfirm')}</Button>
            <Button size="default" disabled={busy} disabledReason={t('common.actionInProgress')} onClick={() => setConfirming(false)}>{t('knowledge.fillPage.stopCancel')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Stack>
  );
}
