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
import type { Problem, ProblemCategory, ProblemInput, ProblemListing, ProblemSummary } from '../loop/views.js';
import { listProblems } from '../loop/views.js';
import type { Unplaced } from '../loop/plan.js';
import { readCodeSnapshot, evaluateCode } from './code.js';
import { problemId, type ProblemDraft, type ProblemNote, type ProblemSection, type ProblemSettings, type RuleSetting } from './types.js';
import { unimplementedRuleNotes } from './rules.js';
import { entityAddress } from '../knowledge/addresses.js';
import { graphProblemTasks } from '../loop/graph.js';
import { problemFingerprint } from '../loop/problem-task.js';
import {
  vanishedCurrentEvidence, pageEvidenceFindings, findEvidenceFindingByIdentity,
  readClassifiedEvidenceIndex, summarizeClassifiedEvidence, pageClassifiedEvidence, findClassifiedEvidenceByIdentity,
  type ClassifiedEvidenceIndex, type StaleEvidence, type EvidenceFindingEntry,
} from '../graph/index.js';
function isReadBound(error: unknown): boolean { return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError' || (error as { code?: unknown }).code === '57014'); }
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { byCodePoint } from '../model/order.js';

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

const EVIDENCE_RULE = 'evidence-applicability';

function readableEvidenceKey(key: Record<string, unknown>): string | undefined {
  for (const field of ['path', 'name', 'identifier', 'title', 'slug', 'id', 'discriminator']) {
    const val = key[field];
    if (typeof val === 'string' && val !== '') return val;
  }
  return undefined;
}

function describeEvidenceFinding(finding: StaleEvidence) {
  const locator = finding.evidence.locator;
  const path = typeof locator?.['path'] === 'string' && locator['path'] !== '' ? locator['path'] : '';
  const line = typeof locator?.['lineStart'] === 'number' ? locator['lineStart'] : null;
  const commit = typeof locator?.['commit'] === 'string' && locator['commit'] !== '' ? locator['commit'].slice(0, 7) : undefined;
  const targetPath = typeof finding.evidence.target.key['path'] === 'string' && finding.evidence.target.key['path'] !== ''
    ? finding.evidence.target.key['path'] : undefined;
  const digest = typeof finding.evidence.target.key['digest'] === 'string' && finding.evidence.target.key['digest'] !== ''
    ? finding.evidence.target.key['digest'].slice(0, 8) : undefined;
  const keyLabel = readableEvidenceKey(finding.key);
  const subjectLabel = path !== '' ? path : keyLabel ?? finding.kind;
  const placeLabel = path !== '' ? path : keyLabel !== undefined ? `${finding.kind} (${keyLabel})` : finding.kind;
  const evidenceLabel = path !== ''
    ? (line !== null ? `${path}:${String(line)}` : commit !== undefined ? `${path} (${commit})` : path)
    : targetPath !== undefined
      ? targetPath
      : commit !== undefined
        ? `commit ${commit}`
        : digest !== undefined
          ? `#${digest}`
          : finding.evidence.target.kind;
  return { path, line, subjectLabel, placeLabel, evidenceLabel };
}

function unavailableTextCode(finding: StaleEvidence): 'evidenceContentMissing' | 'evidenceTargetInvalid' | 'evidenceSupportMissing' | 'evidenceSupportContested' | 'evidenceUnavailable' {
  const detail = finding.reason.toLowerCase();
  if (finding.state.historicalValidity === 'invalid' || detail.includes('mismatch') || detail.includes('exceeds') || detail.includes('locator')) {
    return 'evidenceTargetInvalid';
  }
  if (finding.state.availability === 'unavailable' || detail.includes('retained content') || detail.includes('target identity')) {
    return 'evidenceContentMissing';
  }
  if (detail.includes('contested') || detail.includes('several selected immutable support targets')) {
    return 'evidenceSupportContested';
  }
  if (detail.includes('source support') || detail.includes('support relation') || detail.includes('withdrawn in this context')) {
    return 'evidenceSupportMissing';
  }
  return 'evidenceUnavailable';
}

function evidenceEntryToDraft(entry: EvidenceFindingEntry, evidenceRule: RuleSetting | undefined): ProblemDraft {
  const { finding } = entry;
  const { path, line, subjectLabel, placeLabel, evidenceLabel } = describeEvidenceFinding(finding);
  if (entry.kind === 'stale') {
    return {
      identity: entry.identity, section: 'wiki', rule: EVIDENCE_RULE, kind: EVIDENCE_RULE,
      sonar: 'code-smell', severity: 'minor',
      closed: false, text: { code: 'evidenceStale', args: { subject: subjectLabel, evidence: evidenceLabel, count: entry.count } },
      file: path, line, page: null, pageTitle: null, statement: null, sentence: null, target: null,
      place: { label: placeLabel, href: null, key: null },
      entity: { label: subjectLabel, href: null, key: JSON.stringify(finding.key) },
      evidence: [{ label: evidenceLabel, href: null, key: null }],
      by: null, at: null, source: finding.producer,
    };
  }
  return {
    identity: entry.identity, section: 'wiki', rule: EVIDENCE_RULE, kind: EVIDENCE_RULE,
    sonar: 'code-smell', severity: evidenceRule?.severity ?? 'major',
    closed: false, text: { code: unavailableTextCode(finding), args: { subject: subjectLabel, evidence: evidenceLabel } },
    file: path, line, page: null, pageTitle: null, statement: null, sentence: null, target: null,
    place: { label: placeLabel, href: null, key: null },
    entity: { label: subjectLabel, href: null, key: JSON.stringify(finding.key) },
    evidence: [{ label: evidenceLabel, href: null, key: null }],
    by: null, at: null, source: finding.producer,
  };
}

function shouldReadEvidenceRule(settings: ProblemSettings, dismissed?: ReadonlySet<string>): boolean {
  const evidenceRule = settings.rules[EVIDENCE_RULE];
  if (evidenceRule !== undefined && evidenceRule.enabled !== false) return true;
  const dismissalPrefix = problemId(EVIDENCE_RULE, '');
  return [...dismissed ?? []].some(id => id.startsWith(dismissalPrefix));
}

async function readEvidenceProblems(input: CollectInput): Promise<{ drafts: ProblemDraft[]; notes: ProblemNote[] }> {
  const drafts: ProblemDraft[] = [];
  const notes: ProblemNote[] = [];
  // Decision 0039 items 19/31: current applicability is independent of historical validity.
  const evidenceRule = input.settings.rules[EVIDENCE_RULE];
  if (!shouldReadEvidenceRule(input.settings, input.dismissed)) return { drafts, notes };
  try {
    const contract = graphContractOf(input.manifest);
    const evidence = await vanishedCurrentEvidence(input.owner, contract, { manifest: input.manifest, allFindings: true });
    const staleGroups = new Map<string, StaleEvidence[]>();
    const unavailableEntries: EvidenceFindingEntry[] = [];
    for (const finding of evidence.rows) {
      if (finding.applicability === 'stale') {
        const groupKey = `${finding.kind}:${JSON.stringify(finding.key)}`;
        const held = staleGroups.get(groupKey) ?? [];
        held.push(finding);
        staleGroups.set(groupKey, held);
        continue;
      }
      const identity = `${finding.kind}:${JSON.stringify(finding.key)}:opinion:${finding.opinion}:${JSON.stringify(finding.evidence)}`;
      unavailableEntries.push({ kind: 'unavailable', identity, finding });
    }
    unavailableEntries.sort((a, b) => byCodePoint(a.identity, b.identity));
    for (const entry of unavailableEntries) drafts.push(evidenceEntryToDraft(entry, evidenceRule));
    const staleEntries = [...staleGroups.entries()]
      .map(([groupKey, group]): EvidenceFindingEntry => ({ kind: 'stale', identity: `${groupKey}:stale`, count: group.length, finding: group[0]! }))
      .sort((a, b) => byCodePoint(a.identity, b.identity));
    for (const entry of staleEntries) drafts.push(evidenceEntryToDraft(entry, evidenceRule));
  } catch (error) {
    notes.push({ message: `the evidence applicability check could not be read: ${(error as Error).message}`, textKey: 'consistencyUnread', textArgs: { error: (error as Error).message } });
  }
  return { drafts, notes };
}

async function collectNonEvidenceDrafts(input: CollectInput): Promise<{ drafts: ProblemDraft[]; notes: ProblemNote[] }> {
  const notes: ProblemNote[] = [];
  const drafts: ProblemDraft[] = [];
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
  // A rule whose predicate no section implements is said once, whatever section it names (madarch-8bdc.13).
  notes.push(...unimplementedRuleNotes(input.settings));
  return { drafts, notes };
}

/** Collects the three sections: code rules over the graph, an explicit note for retired Markdown question rules, the wiki's own findings. */
export async function collectProblems(input: CollectInput): Promise<ProblemListing> {
  const evidenceProblems = readEvidenceProblems(input);
  const { drafts, notes } = await collectNonEvidenceDrafts(input);
  const evidence = await evidenceProblems;
  notes.push(...evidence.notes);
  const listing = await listProblems({
    productFolder: input.productFolder, graph: input.graph, manifest: input.manifest, resolve: input.resolve, findings: input.findings,
    settings: input.settings,
    ...(input.repository === undefined ? {} : { repository: input.repository }),
    ...(input.unplaced === undefined ? {} : { unplaced: input.unplaced }),
    ...(input.dismissed === undefined ? {} : { dismissed: input.dismissed }),
    ...(input.agentQuestions === undefined ? {} : { agentQuestions: input.agentQuestions }),
    extraProblems: drafts.concat(evidence.drafts).map(problemOf),
  });
  const evidenceRows = listing.problems.filter(problem => problem.rule === EVIDENCE_RULE && !problem.closed);
  const unavailableCount = evidenceRows.filter(problem => problem.text.code !== 'evidenceStale').length;
  const staleCount = evidenceRows.length - unavailableCount;
  const categories = listing.categories.map(category => category.rule !== EVIDENCE_RULE ? category : {
    ...category,
    severity: unavailableCount > 0 ? (input.settings.rules[EVIDENCE_RULE]?.severity ?? 'major') : 'minor',
    breakdown: { unavailable: unavailableCount, stale: staleCount },
  });
  return { ...listing, categories, notes: [...notes, ...listing.notes].map((note) => readerNote(note, input.productFolder)) };
}

/**
 * Lightweight exact summary of all problems without materializing evidence-applicability Problem rows or running
 * per-row task linking. Non-evidence problems are returned so opening a non-evidence group needs no re-walk.
 */
export async function collectProblemSummary(input: CollectInput): Promise<{
  readonly summary: Omit<ProblemSummary, 'revision'>;
  readonly otherProblems: readonly Problem[];
  readonly evidenceIndex: ClassifiedEvidenceIndex | null;
}> {
  const notes: ProblemNote[] = [];
  const evidenceRule = input.settings.rules[EVIDENCE_RULE];
  const evidenceActive = evidenceRule !== undefined && evidenceRule.enabled !== false;
  const evidencePromise = shouldReadEvidenceRule(input.settings, input.dismissed)
    ? readClassifiedEvidenceIndex(input.owner, graphContractOf(input.manifest), { manifest: input.manifest })
      .then((index) => ({
        index,
        counts: summarizeClassifiedEvidence(index, {
          ...(input.dismissed === undefined ? {} : { dismissed: input.dismissed }),
          ruleId: EVIDENCE_RULE,
        }),
      }))
      .catch((error: unknown) => {
        if (isReadBound(error)) throw error;
        notes.push({ message: `the evidence applicability check could not be read: ${(error as Error).message}`, textKey: 'consistencyUnread', textArgs: { error: (error as Error).message } });
        return { index: null, counts: { unavailable: 0, stale: 0, dismissed: 0 } };
      })
    : Promise.resolve({ index: null, counts: { unavailable: 0, stale: 0, dismissed: 0 } });
  const nonEvidence = await collectNonEvidenceDrafts(input);
  notes.push(...nonEvidence.notes);
  const listing = await listProblems({
    productFolder: input.productFolder, graph: input.graph, manifest: input.manifest, resolve: input.resolve, findings: input.findings,
    settings: input.settings,
    ...(input.repository === undefined ? {} : { repository: input.repository }),
    ...(input.unplaced === undefined ? {} : { unplaced: input.unplaced }),
    ...(input.dismissed === undefined ? {} : { dismissed: input.dismissed }),
    ...(input.agentQuestions === undefined ? {} : { agentQuestions: input.agentQuestions }),
    extraProblems: nonEvidence.drafts.map(problemOf),
  });
  const { index: evidenceIndex, counts: evidence } = await evidencePromise;
  const evidenceOpen = evidenceActive ? evidence.unavailable + evidence.stale : 0;
  const sections: Record<ProblemSection, number> = {
    code: listing.sections.code,
    documents: listing.sections.documents,
    wiki: listing.sections.wiki + evidenceOpen,
  };
  const sectionOrder: readonly ProblemSection[] = ['code', 'documents', 'wiki'];
  const categories: ProblemCategory[] = [...listing.categories];
  if (evidenceActive && evidenceOpen > 0) {
    categories.push({
      rule: EVIDENCE_RULE,
      kind: EVIDENCE_RULE,
      section: 'wiki',
      sonar: 'code-smell',
      severity: evidence.unavailable > 0 ? (evidenceRule.severity ?? 'major') : 'minor',
      count: evidenceOpen,
      open: evidenceOpen,
      closed: 0,
      breakdown: { unavailable: evidence.unavailable, stale: evidence.stale },
      label: { ...evidenceRule.label },
    });
    categories.sort((a, b) => sectionOrder.indexOf(a.section) - sectionOrder.indexOf(b.section) || byCodePoint(a.rule, b.rule));
  }
  return {
    summary: {
      categories,
      sections,
      open: listing.open + evidenceOpen,
      closed: listing.closed,
      dismissed: listing.dismissed + evidence.dismissed,
      notes: [...notes, ...listing.notes].map((note) => readerNote(note, input.productFolder)),
    },
    otherProblems: listing.problems,
    evidenceIndex,
  };
}

/** Reads one deterministic page from a pre-classified evidence index without re-scanning the graph. */
export async function readEvidenceProblemPageFromIndex(input: {
  readonly owner: DatabaseOwner;
  readonly index: ClassifiedEvidenceIndex;
  readonly settings: ProblemSettings;
  readonly dismissed?: ReadonlySet<string>;
  readonly offset: number;
  readonly limit: number;
  readonly kind?: 'unavailable' | 'stale';
}): Promise<{ readonly total: number; readonly offset: number; readonly limit: number; readonly hasMore: boolean; readonly problems: readonly Problem[] }> {
  const evidenceRule = input.settings.rules[EVIDENCE_RULE];
  if (evidenceRule === undefined || evidenceRule.enabled === false) {
    return { total: 0, offset: input.offset, limit: input.limit, hasMore: false, problems: [] };
  }
  const page = await pageClassifiedEvidence(input.owner, input.index, {
    ...(input.dismissed === undefined ? {} : { dismissed: input.dismissed }),
    ruleId: EVIDENCE_RULE,
    offset: input.offset,
    limit: input.limit,
    ...(input.kind === undefined ? {} : { kind: input.kind }),
  });
  return {
    total: page.total,
    offset: page.offset,
    limit: page.limit,
    hasMore: page.hasMore,
    problems: page.items.map(entry => problemOf(evidenceEntryToDraft(entry, evidenceRule))),
  };
}

/** Targeted lookup of one evidence-applicability problem from a pre-classified index. */
export async function findEvidenceProblemByIdFromIndex(input: {
  readonly owner: DatabaseOwner;
  readonly index: ClassifiedEvidenceIndex;
  readonly settings: ProblemSettings;
  readonly dismissed?: ReadonlySet<string>;
  readonly id: string;
}): Promise<Problem | undefined> {
  const evidenceRule = input.settings.rules[EVIDENCE_RULE];
  if (evidenceRule === undefined || evidenceRule.enabled === false) return undefined;
  if (input.dismissed?.has(input.id) === true) return undefined;
  const prefix = problemId(EVIDENCE_RULE, '');
  if (!input.id.startsWith(prefix)) return undefined;
  const identity = input.id.slice(prefix.length);
  if (identity === '') return undefined;
  const entry = await findClassifiedEvidenceByIdentity(input.owner, input.index, identity);
  return entry === undefined ? undefined : problemOf(evidenceEntryToDraft(entry, evidenceRule));
}

/** Reads one deterministic page of evidence-applicability problems (unavailable first, then stale). */
export async function readEvidenceProblemPage(input: {
  readonly owner: DatabaseOwner;
  readonly manifest: KindsManifest;
  readonly settings: ProblemSettings;
  readonly dismissed?: ReadonlySet<string>;
  readonly offset: number;
  readonly limit: number;
  readonly kind?: 'unavailable' | 'stale';
}): Promise<{ readonly total: number; readonly offset: number; readonly limit: number; readonly hasMore: boolean; readonly problems: readonly Problem[] }> {
  const evidenceRule = input.settings.rules[EVIDENCE_RULE];
  if (evidenceRule === undefined || evidenceRule.enabled === false) {
    return { total: 0, offset: input.offset, limit: input.limit, hasMore: false, problems: [] };
  }
  const page = await pageEvidenceFindings(input.owner, graphContractOf(input.manifest), {
    manifest: input.manifest,
    ...(input.dismissed === undefined ? {} : { dismissed: input.dismissed }),
    ruleId: EVIDENCE_RULE,
    offset: input.offset,
    limit: input.limit,
    ...(input.kind === undefined ? {} : { kind: input.kind }),
  });
  return {
    total: page.total,
    offset: page.offset,
    limit: page.limit,
    hasMore: page.hasMore,
    problems: page.items.map(entry => problemOf(evidenceEntryToDraft(entry, evidenceRule))),
  };
}

/** Targeted lookup of one evidence-applicability problem by its full id (`evidence-applicability\0<identity>`). */
export async function findEvidenceProblemById(input: {
  readonly owner: DatabaseOwner;
  readonly manifest: KindsManifest;
  readonly settings: ProblemSettings;
  readonly dismissed?: ReadonlySet<string>;
  readonly id: string;
}): Promise<Problem | undefined> {
  const evidenceRule = input.settings.rules[EVIDENCE_RULE];
  if (evidenceRule === undefined || evidenceRule.enabled === false) return undefined;
  if (input.dismissed?.has(input.id) === true) return undefined;
  const prefix = problemId(EVIDENCE_RULE, '');
  if (!input.id.startsWith(prefix)) return undefined;
  const identity = input.id.slice(prefix.length);
  if (identity === '') return undefined;
  const entry = await findEvidenceFindingByIdentity(input.owner, graphContractOf(input.manifest), {
    manifest: input.manifest,
    identity,
  });
  return entry === undefined ? undefined : problemOf(evidenceEntryToDraft(entry, evidenceRule));
}

export async function linkProblemsSlice(problems: readonly Problem[], graph: GraphReader, manifest: KindsManifest): Promise<readonly Problem[]> {
  if (problems.length === 0) return problems;
  // «Создать задачу» already opened a task for some of these problems: each row links to its task instead of offering a
  // second one (madarch-64o5.104). A task of a problem the page no longer lists is not linked, and is not judged here.
  const tasks = await graphProblemTasks(graph, manifest, async () => {
    const keys = problems.flatMap(({ entity }) => typeof entity?.key === 'string' ? [entity.key] : []);
    const byKey = await graph.findMany(keys);
    return problems.map((problem) => {
      const key = problem.entity?.key;
      const targets = typeof key === 'string' ? byKey.get(key) ?? [] : [];
      const target = targets[0];
      if (targets.length > 1 || (target !== undefined && target.uid === undefined)) throw new Error(`${manifest.file}:1: problem ${problem.rule} requires an unambiguous graph target UID`);
      return { id: problem.id, rule: problem.rule, fingerprint: problemFingerprint(problem, target?.uid ?? null) };
    });
  });
  return tasks.size === 0 ? problems : problems.map((problem) => {
    const task = tasks.get(problem.id);
    return task === undefined ? problem : { ...problem, task: { label: task.title, href: task.href, key: `task:${task.uid}` } };
  });
}

export async function linkProblemTasks(listing: ProblemListing, graph: GraphReader, manifest: KindsManifest): Promise<ProblemListing> {
  const problems = await linkProblemsSlice(listing.problems, graph, manifest);
  return problems === listing.problems ? listing : { ...listing, problems };
}

;
export * from './types.js';
