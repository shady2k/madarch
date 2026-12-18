/**
 * The Problems page over the whole product (madarch-m38l.19): one listing of
 * what is wrong in the code, in the documents and in the wiki. The three
 * sections judge facts already in the graph and in the loop's own files; the
 * page shows one shape for all of them, and each problem says the rule that
 * found it, its Sonar kind and severity, the place and the entity it is
 * about, one sentence in the reader's language, the evidence path, and what a person can do.
 */
import type { DatabaseOwner } from '../adapters/database-owner.js';
import type { GraphReader } from '../knowledge/graph-read.js';
import type { Finding } from '../product/manifest/kinds.js';
import type { Resolution } from '../knowledge/resolve.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import type { Problem, ProblemInput, ProblemListing } from '../loop/views.js';
import { listProblems } from '../loop/views.js';
import type { Unplaced } from '../loop/plan.js';
import { readCodeSnapshot, evaluateCode } from './code.js';
import { problemId, type ProblemDraft, type ProblemNote, type ProblemSettings } from './types.js';
import { unimplementedRuleNotes } from './rules.js';
import { entityAddress } from '../knowledge/addresses.js';
import { graphProblemTasks } from '../loop/graph.js';
import { problemFingerprint } from '../loop/problem-task.js';
import { vanishedCurrentEvidence, type StaleEvidence } from '../graph/index.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';

export interface CollectInput {
  readonly productFolder: string;
  readonly owner: DatabaseOwner;
  readonly manifest: KindsManifest;
  readonly graph: GraphReader;
  /** The kinds the product's manifest declares as its findings kinds (`findings: true`): the engine names none. */
  readonly findingKinds?: readonly string[];
  readonly settings: ProblemSettings;
  readonly resolve: (url: string) => Promise<Resolution>;
  readonly findings: readonly Finding[];
  readonly repository?: ProblemInput['repository'];
  readonly unplaced?: readonly Unplaced[];
  readonly dismissed?: ReadonlySet<string>;
  /** The agent's unanswered questions, from the one question projection: the listing's rows of them (ALX-3472). */
  readonly agentQuestions?: ProblemInput['agentQuestions'];
}

/** One draft as the page's row, with its stable id. */
function problemOf(draft: ProblemDraft): Problem {
  return {
    id: problemId(draft.rule, draft.identity), identity: draft.identity,
    section: draft.section, rule: draft.rule, kind: draft.kind, sonar: draft.sonar, severity: draft.severity,
    closed: draft.closed,
    page: draft.page, pageTitle: draft.pageTitle, statement: draft.statement, sentence: draft.sentence,
    target: draft.target, text: draft.text, file: draft.file, line: draft.line,
    ...(draft.source === undefined ? {} : { source: draft.source }),
    place: draft.place, entity: draft.entity, evidence: draft.evidence,
    by: draft.by, at: draft.at,
    ...(draft.scope === undefined ? {} : { scope: draft.scope }),
    ...(draft.words === undefined ? {} : { words: draft.words }),
  };
}

/**
 * A note's words as a reader reads them (madarch-blko): a file inside the product is named by its path in the product
 * (`madarch/catalog.yaml:7583`), never by the folder this machine keeps the product in, which is no reader's word. The
 * engine composed the note where the product folder was not at hand to shorten it, so the one place that knows both
 * rewrites it here — the sentence, and the values a language's own words fill.
 */
function readerNote(note: ProblemNote, productFolder: string): ProblemNote {
  const inside = productFolder.endsWith('/') ? productFolder.slice(0, -1) : productFolder;
  if (inside === '') return note;
  const shorten = (value: string): string => value.replaceAll(`${inside}/`, '');
  const args = note.textArgs === undefined ? undefined : Object.fromEntries(Object.entries(note.textArgs).map(([key, value]) => [key, typeof value === 'string' ? shorten(value) : value]));
  return { message: shorten(note.message), ...(note.textKey === undefined ? {} : { textKey: note.textKey }), ...(args === undefined ? {} : { textArgs: args }) };
}

async function readEvidenceProblems(input: CollectInput): Promise<{ drafts: ProblemDraft[]; notes: ProblemNote[] }> {
  const drafts: ProblemDraft[] = [];
  const notes: ProblemNote[] = [];
  // Decision 0039 items 19/31: current applicability is independent of historical validity.
  const rule = 'evidence-applicability';
  const evidenceRule = input.settings.rules[rule];
  if (evidenceRule === undefined || evidenceRule.enabled === false) {
    const dismissalPrefix = problemId(rule, '');
    if (![...input.dismissed ?? []].some(id => id.startsWith(dismissalPrefix))) return { drafts, notes };
  }
  try {
    const contract = graphContractOf(input.manifest);
    const evidence = await vanishedCurrentEvidence(input.owner, contract, { manifest: input.manifest, allFindings: true });
    const readableKey = (key: Record<string, unknown>): string | undefined => {
      for (const field of ['path', 'name', 'identifier', 'title', 'slug', 'id']) {
        const val = key[field];
        if (typeof val === 'string' && val !== '') return val;
      }
      return undefined;
    };
    const describe = (finding: StaleEvidence) => {
      const locator = finding.evidence.locator;
      const path = typeof locator?.['path'] === 'string' && locator['path'] !== '' ? locator['path'] : '';
      const line = typeof locator?.['lineStart'] === 'number' ? locator['lineStart'] : null;
      const commit = typeof locator?.['commit'] === 'string' && locator['commit'] !== '' ? locator['commit'].slice(0, 7) : undefined;
      const digest = typeof finding.evidence.target.key['digest'] === 'string' ? finding.evidence.target.key['digest'].slice(0, 12) : undefined;
      const keyLabel = readableKey(finding.key);
      const subjectLabel = path !== '' ? path : keyLabel ?? finding.kind;
      const placeLabel = path !== '' ? path : keyLabel !== undefined ? `${finding.kind} (${keyLabel})` : finding.kind;
      const evidenceLabel = path !== ''
        ? (line !== null ? `${path}:${String(line)}` : commit !== undefined ? `${path} (${commit})` : path)
        : digest !== undefined ? `${finding.evidence.target.kind}#${digest}` : finding.evidence.target.kind;
      return { path, line, subjectLabel, placeLabel, evidenceLabel };
    };
    const unavailableTextCode = (finding: StaleEvidence): 'evidenceContentMissing' | 'evidenceTargetInvalid' | 'evidenceSupportAmbiguous' | 'evidenceSupportMissing' | 'evidenceSupportContested' | 'evidenceUnavailable' => {
      const detail = finding.reason.toLowerCase();
      if (finding.state.historicalValidity === 'invalid' || detail.includes('mismatch') || detail.includes('exceeds') || detail.includes('locator')) {
        return 'evidenceTargetInvalid';
      }
      if (finding.state.availability === 'unavailable' || detail.includes('retained content') || detail.includes('target identity')) {
        return 'evidenceContentMissing';
      }
      if (detail.includes('indistinguishable') || detail.includes('re-verification') || detail.includes('ambiguous')) {
        return 'evidenceSupportAmbiguous';
      }
      if (detail.includes('contested') || detail.includes('several selected immutable support targets')) {
        return 'evidenceSupportContested';
      }
      if (detail.includes('source support') || detail.includes('support relation') || detail.includes('support edge') || detail.includes('withdrawn in this context')) {
        return 'evidenceSupportMissing';
      }
      return 'evidenceUnavailable';
    };
    const staleGroups = new Map<string, StaleEvidence[]>();
    for (const finding of evidence.rows) {
      if (finding.applicability === 'stale') {
        const groupKey = `${finding.kind}:${JSON.stringify(finding.key)}`;
        const held = staleGroups.get(groupKey) ?? [];
        held.push(finding);
        staleGroups.set(groupKey, held);
        continue;
      }
      const { path, line, subjectLabel, placeLabel, evidenceLabel } = describe(finding);
      const identity = `${finding.kind}:${JSON.stringify(finding.key)}:opinion:${finding.opinion}:${JSON.stringify(finding.evidence)}`;
      drafts.push({
        identity, section: 'wiki', rule, kind: 'evidence-applicability',
        sonar: 'code-smell', severity: evidenceRule?.severity ?? 'major',
        closed: false, text: { code: unavailableTextCode(finding), args: { subject: subjectLabel, evidence: evidenceLabel } },
        file: path, line, page: null, pageTitle: null, statement: null, sentence: null, target: null,
        place: { label: placeLabel, href: null, key: null },
        entity: { label: subjectLabel, href: null, key: JSON.stringify(finding.key) },
        evidence: [{ label: evidenceLabel, href: null, key: null }],
        by: null, at: null, source: finding.producer,
      });
    }
    for (const [groupKey, group] of staleGroups) {
      const first = group[0]!;
      const { path, line, subjectLabel, placeLabel, evidenceLabel } = describe(first);
      drafts.push({
        identity: `${groupKey}:stale`, section: 'wiki', rule, kind: 'evidence-applicability',
        sonar: 'code-smell', severity: 'minor',
        closed: false, text: { code: 'evidenceStale', args: { subject: subjectLabel, evidence: evidenceLabel, count: group.length } },
        file: path, line, page: null, pageTitle: null, statement: null, sentence: null, target: null,
        place: { label: placeLabel, href: null, key: null },
        entity: { label: subjectLabel, href: null, key: JSON.stringify(first.key) },
        evidence: [{ label: evidenceLabel, href: null, key: null }],
        by: null, at: null, source: first.producer,
      });
    }
  } catch (error) {
    notes.push({ message: `the evidence applicability check could not be read: ${(error as Error).message}`, textKey: 'consistencyUnread', textArgs: { error: (error as Error).message } });
  }
  return { drafts, notes };
}

/** Collects the three sections: code rules over the graph, an explicit note for retired Markdown question rules, the wiki's own findings. */
export async function collectProblems(input: CollectInput): Promise<ProblemListing> {
  const notes: ProblemNote[] = [];
  const drafts: ProblemDraft[] = [];
  const evidenceProblems = readEvidenceProblems(input);
  try {
    const snapshot = await readCodeSnapshot(input.graph, input.manifest, input.settings);
    const judged = evaluateCode(snapshot, input.settings);
    drafts.push(...judged.problems);
    notes.push(...judged.notes);
  } catch (error) {
    notes.push({ message: `the code section could not be judged: ${(error as Error).message}`, textKey: 'codeUnjudged', textArgs: { error: (error as Error).message } });
  }
  // What a producer stated about the graph's own consistency: the product's findings kinds hold one entity a finding
  // (madarch-stm0.7.1). The engine reads the kind's declared fields, and a kind that declares nothing is no findings kind.
  try {
    for (const kind of input.findingKinds ?? []) {
      const found = await input.graph.byPrefix(kind, `${kind}:`, 5_000);
      for (const entity of found.rows) {
        const rule = typeof entity.properties['rule'] === 'string' ? entity.properties['rule'] : 'consistency';
        const subject = typeof entity.properties['subject'] === 'string' ? entity.properties['subject'] : '';
        const cause = typeof entity.properties['cause'] === 'string' ? entity.properties['cause'] : entity.label;
        drafts.push({
          section: 'code', rule, kind: 'bug', sonar: 'bug',
          severity: entity.properties['severity'] === 'blocker' || entity.properties['severity'] === 'critical' || entity.properties['severity'] === 'major' || entity.properties['severity'] === 'minor' || entity.properties['severity'] === 'info' ? entity.properties['severity'] : 'major',
          closed: false, text: { code: 'consistencyFinding', args: { cause } }, file: '', line: null, page: null, pageTitle: null,
          statement: null, sentence: null, target: subject === '' ? null : subject,
          place: { label: kind, href: null, key: entity.key },
          entity: subject === '' ? null : { label: subject, href: entityAddress(subject), key: subject },
          evidence: [], by: null, at: null, identity: entity.key,
        });
      }
      if (found.total > found.rows.length) notes.push({ message: `the consistency section reads the first ${String(found.rows.length)} of ${String(found.total)} findings: the rest are not shown`, textKey: 'consistencyTruncated', textArgs: { shown: found.rows.length, total: found.total } });
    }
  } catch (error) {
    notes.push({ message: `the consistency section could not be read: ${(error as Error).message}`, textKey: 'consistencyUnread', textArgs: { error: (error as Error).message } });
  }
  const evidence = await evidenceProblems;
  notes.push(...evidence.notes);
  // A rule whose predicate no section implements is said once, whatever section it names (madarch-8bdc.13).
  notes.push(...unimplementedRuleNotes(input.settings));
  const listing = await listProblems({
    productFolder: input.productFolder, graph: input.graph, manifest: input.manifest, resolve: input.resolve, findings: input.findings,
    settings: input.settings,
    ...(input.repository === undefined ? {} : { repository: input.repository }),
    ...(input.unplaced === undefined ? {} : { unplaced: input.unplaced }),
    ...(input.dismissed === undefined ? {} : { dismissed: input.dismissed }),
    ...(input.agentQuestions === undefined ? {} : { agentQuestions: input.agentQuestions }),
    extraProblems: drafts.concat(evidence.drafts).map(problemOf),
  });
  return { ...listing, notes: [...notes, ...listing.notes].map((note) => readerNote(note, input.productFolder)) };
}

export async function linkProblemTasks(listing: ProblemListing, graph: GraphReader, manifest: KindsManifest): Promise<ProblemListing> {
  // «Создать задачу» already opened a task for some of these problems: each row links to its task instead of offering a
  // second one (madarch-64o5.104). A task of a problem the page no longer lists is not linked, and is not judged here.
  const tasks = await graphProblemTasks(graph, manifest, async () => {
    const keys = listing.problems.flatMap(({ entity }) => typeof entity?.key === 'string' ? [entity.key] : []);
    const byKey = await graph.findMany(keys);
    return listing.problems.map((problem) => {
      const key = problem.entity?.key;
      const targets = typeof key === 'string' ? byKey.get(key) ?? [] : [];
      const target = targets[0];
      if (targets.length > 1 || (target !== undefined && target.uid === undefined)) throw new Error(`${manifest.file}:1: problem ${problem.rule} requires an unambiguous graph target UID`);
      return { id: problem.id, rule: problem.rule, fingerprint: problemFingerprint(problem, target?.uid ?? null) };
    });
  });
  const problems = tasks.size === 0 ? listing.problems : listing.problems.map((problem) => {
    const task = tasks.get(problem.id);
    return task === undefined ? problem : { ...problem, task: { label: task.title, href: task.href, key: `task:${task.uid}` } };
  });
  return { ...listing, problems };
}

;
export * from './types.js';
