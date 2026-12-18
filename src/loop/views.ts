/**
 * What the wiki shows of the loop (madarch-m38l.7): the questions and their
 * answers, and the problems: corrections people recorded and what the engine
 * found itself (a ground that is gone, a link that names nothing, a file it
 * cannot read). The rows are plain data; the app words them, in both languages.
 * Every problem says what it needs, and its sentence is a code the app says in the reader's language.
 */
import { byCodePoint } from '../model/order.js';
import { changedGrounds, graphKnowledgePages, type IndexedPage } from '../knowledge/index/index.js';
import { pageOpinionKinds } from '../knowledge/markdown.js';
import { declaredKindReads } from '../fill/stages/plugin-contract.js';
import { KINDS_FILE, type FindingKind, type KindsManifest } from '../product/manifest/kinds.js';
import { entityAddress, sourceAddress, type BrokenWhy, type Resolution } from '../knowledge/resolve.js';
import { entityPageAddress } from '../knowledge/addresses.js';
import { questionProjection } from '../knowledge/question-projection.js';
import type { WaitingQuestions } from '../graph/questions.js';
import { DOMAINS_FOLDER, PRODUCT_PATH } from '../knowledge/units.js';
import type { Author } from './entities.js';
import type { LoopGraph } from './graph.js';
import type { ProblemText, ProblemTextCode } from '../problems/types.js';
import type { Unplaced } from './plan.js';
import { ruleForKind } from '../problems/rules.js';
import { problemId, type ProblemLink, type ProblemNote, type ProblemSection, type ProblemSeverity, type ProblemSettings, type ProblemScope, type SonarKind } from '../problems/types.js';

// ---- problems ---------------------------------------------------------------------------------

/** The kind of a wiki finding; the code and the documents carry kinds of their own. */
type ProblemKind = 'correction' | 'ground-removed' | 'broken-link' | 'unreadable-file' | 'unplaced' | 'manifest' | 'open-question';

export interface Problem {
  /** The problem's stable id: its rule and the place it names, never its position in the list. */
  readonly id: string;
  /** The original finding key used with the rule to form the stable id. */
  readonly identity: string;
  /** The section of the Problems page the problem belongs to. */
  readonly section: ProblemSection;
  /** The rule that found it (`wiki.broken-link`, `security.sql-input`, ...); the manifest tunes rules by this id. */
  readonly rule: string;
  /** The kind of finding in the SonarQube taxonomy. */
  readonly kind: string;
  readonly sonar: SonarKind;
  readonly severity: ProblemSeverity;
  /** The place it stands, as a link; the entity page it is about, when there is one. */
  readonly place: ProblemLink;
  readonly entity: ProblemLink | null;
  /** The chain that shows why (input → builder → sink), each a link where one can be opened. */
  readonly evidence: readonly ProblemLink[];
  /** What «Создать задачу» opens a task on; absent where the page offers no task. */
  readonly scope?: ProblemScope;
  /** A correction that a rewrite already used is closed. */
  readonly closed: boolean;
  /** The page it is about (id), when there is one. */
  readonly page: string | null;
  readonly pageTitle: string | null;
  readonly statement: string | null;
  readonly sentence: string | null;
  /** The ground or link that is broken, or the correction's slug. */
  readonly target: string | null;
  /** The problem's sentence as the code the app says in the reader's language, and its values. */
  readonly text: ProblemText;
  readonly file: string;
  readonly line: number | null;
  /** The file's place on this machine, when the reader knows it: the identity above is what a reader navigates by. */
  readonly source?: string;
  readonly by: Author | null;
  readonly at: string | null;
  /** The finding in both of the wiki's languages, when its rule states it: the words a task opened from it carries. */
  readonly words?: Readonly<Record<'en' | 'ru', string>>;
  /** The task a person already opened from this problem: the page links to it instead of opening a second. */
  readonly task?: ProblemLink;
  /**
   * The question a person answers here (ALX-3472): its kind and its stable id, written through the one authored path.
   * A row with an answer offers the form; a row without one offers none.
   */
  readonly answer?: { readonly kind: string; readonly uid: string };
}

export interface ProblemSummary {
  /** The graph/product revision key this summary was computed from. */
  readonly revision: string;
  /** One row per rule: the Problems page's first level (madarch-8bdc.2.5). */
  readonly categories: readonly ProblemCategory[];
  /** How many problems each section of the page holds, dismissals left out. */
  readonly sections: Readonly<Record<ProblemSection, number>>;
  readonly open: number;
  readonly closed: number;
  /** Problems a person marked «Не проблема»; their records are files in the product repository. */
  readonly dismissed: number;
  /** Why a check could not be made (no single repository, say): said, never skipped silently. */
  readonly notes: readonly ProblemNote[];
}

export interface ProblemGroupPage {
  readonly revision: string;
  readonly rule: string;
  readonly section: ProblemSection | null;
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly problems: readonly Problem[];
}

export interface ProblemListing {
  readonly problems: readonly Problem[];
  /** One row per rule: the Problems page's first level (madarch-8bdc.2.5). */
  readonly categories: readonly ProblemCategory[];
  /** How many problems each section of the page holds, dismissals left out. */
  readonly sections: Readonly<Record<ProblemSection, number>>;
  readonly open: number;
  readonly closed: number;
  /** Problems a person marked «Не проблема»; their records are files in the product repository. */
  readonly dismissed: number;
  /** Why a check could not be made (no single repository, say): said, never skipped silently. */
  readonly notes: readonly ProblemNote[];
}

/** One rule of the Problems page's first level, with the count it holds. */
export interface ProblemCategory {
  readonly rule: string;
  readonly kind: string;
  readonly section: ProblemSection;
  readonly sonar: SonarKind;
  readonly severity: ProblemSeverity;
  /** Every problem of this rule, open and closed; dismissals are left out. */
  readonly count: number;
  readonly open: number;
  readonly closed: number;
  /** Optional rule-specific breakdown (e.g. unavailable vs stale for evidence-applicability). */
  readonly breakdown?: { readonly unavailable: number; readonly stale: number };
  /** The rule's own name per interface language, from the manifest; the app prefers the locale's one-line meaning. */
  readonly label?: Readonly<Record<string, string>>;
}

export interface ProblemInput {
  readonly graph: LoopGraph;
  readonly productFolder: string;
  readonly manifest: KindsManifest;
  /** The single code repository the pages are written from, with the commit the graph describes; absent when there is not exactly one. */
  readonly repository?: { readonly name: string; readonly path: string; readonly commit: string };
  readonly resolve: (url: string) => Promise<Resolution>;
  /** Findings of the manifest and of the product's Markdown, already read. */
  readonly findings: readonly { readonly file: string; readonly line: number; readonly message: string; readonly kind?: FindingKind; readonly source?: string; readonly textKey?: string; readonly textArgs?: Record<string, string | number> }[];
  readonly unplaced?: readonly Unplaced[];
  /** The product's `problems:` rules and thresholds, read from its manifest (`problems:`). */
  readonly settings: ProblemSettings;
  /** Ids a person marked «Не проблема»: they are left out of the sections and counted. */
  readonly dismissed?: ReadonlySet<string>;
  /** The code and document sections, already judged; the wiki finds its own. */
  readonly extraProblems?: readonly Problem[];
  /**
   * The questions an agent opened and no person answered yet, as `src/graph/questions.ts` reads them (ALX-3472): the one
   * projection every question surface takes its slice of. A caller without a store hands none.
   */
  readonly agentQuestions?: WaitingQuestions;
}

const isPage = (page: IndexedPage): boolean => page.file === PRODUCT_PATH || page.file.startsWith(`${DOMAINS_FOLDER}/`);

/** The place of a wiki finding: the page when there is one, else the file and its line. */
const placeOfWiki = (page: string | null, file: string, line: number | null): ProblemLink => {
  if (page !== null) return { label: page, href: entityAddress(page), key: page };
  // A file of a repository is a place in that repository's source; a product file has no repository in the query.
  const parts = file.split('/');
  const repository = parts[0] === 'repos' && parts[1] !== '' && parts.length > 2 && parts.slice(2).join('/') !== '' ? parts[1] : undefined;
  const href = repository === undefined
    ? sourceAddress(null, file, line ?? undefined)
    : sourceAddress(repository, parts.slice(2).join('/'), line ?? undefined);
  return { label: line === null ? file : `${file}:${line}`, href, key: null };
};

/** The sentence of a broken link, from the resolution's own code: the engine stores no English sentence. */
function brokenLinkText(why: BrokenWhy): ProblemText {
  switch (why.code) {
    case 'empty': return { code: 'brokenLinkEmpty' };
    case 'no-entity': return { code: 'brokenLinkNoEntity', args: { key: why.key } };
    case 'no-path': return { code: 'brokenLinkNoPath' };
    case 'no-document': return { code: 'brokenLinkNoDocument', args: { path: why.path } };
    case 'no-section': return { code: 'brokenLinkNoSection', args: { path: why.path, anchor: why.anchor, repos: why.repos } };
  }
}

/**
 * One wiki finding, with the rule that names it: the rule data gives the Sonar kind and the
 * severity, the manifest may lower the severity, and the id is the rule with the place it names.
 */
function wikiProblem(
  kind: ProblemKind,
  identity: string,
  fields: {
    text: ProblemText; file: string; line: number | null; target: string | null; page: string | null; pageTitle: string | null;
    statement: string | null; sentence: string | null; closed: boolean; by: Author | null; at: string | null;
    source?: string; place?: ProblemLink; entity?: ProblemLink | null; evidence?: readonly ProblemLink[];
    answer?: { readonly kind: string; readonly uid: string };
    textKey?: string; textArgs?: Record<string, string | number>;
    words?: Readonly<Record<'en' | 'ru', string>>;
  },
  settings: ProblemSettings,
  notes: ProblemNote[],
): Problem | undefined {
  const rule = ruleForKind(settings, kind);
  if (rule === undefined) {
    const note = `the manifest declares no wiki rule of the kind "${kind}": the findings it would name are not on the page`;
    if (!notes.some((held) => held.message === note)) notes.push({ message: note, textKey: 'noWikiRule', textArgs: { kind } });
    return undefined;
  }
  const severity = rule.severity;
  const place = fields.place ?? placeOfWiki(fields.page, fields.file, fields.line);
  const entity = fields.entity ?? (fields.page === null ? null : { label: fields.pageTitle ?? fields.page, href: entityAddress(fields.page), key: fields.page });
  return {
    id: problemId(rule.id, identity), identity, section: rule.section, rule: rule.id, kind, sonar: rule.sonar, severity,
    closed: fields.closed,
    page: fields.page, pageTitle: fields.pageTitle, statement: fields.statement, sentence: fields.sentence,
    target: fields.target, text: fields.text, file: fields.file, line: fields.line,
    ...(fields.words === undefined ? {} : { words: fields.words }),
    ...(fields.source === undefined ? {} : { source: fields.source }),
    place, entity,
    evidence: fields.evidence ?? [],
    ...(fields.answer === undefined ? {} : { answer: fields.answer }),
    by: fields.by, at: fields.at,
    ...((fields.file === '' || rule.action === 'none') ? {} : { scope: { type: 'file', path: fields.file } }),
  };
}

/** The fields a finding does not name, for the row builders that fill only the ones they know. */
const none = { page: null, pageTitle: null, statement: null, sentence: null, target: null, by: null, at: null, file: '', line: null, closed: false } as const;

/**
 * The rows of the questions an agent opened through `open_question` and no person answered yet (ALX-3472). The questions
 * themselves are read once, in `src/graph/questions.ts`, and the product hands their slice here: ownership is the
 * attempt's own edge, the waiting state the product's answer field, so the listing, a run's page and a page's journal
 * never disagree about one question. The row carries the question and its entity, and what a person answers: the
 * question's own kind and id, which the page writes the answer through.
 */
function waitingQuestionProblems(input: ProblemInput, notes: ProblemNote[]): Problem[] {
  const waiting = input.agentQuestions;
  const projection = questionProjection(input.manifest);
  if (waiting === undefined || projection === undefined) return [];
  if (waiting.truncated) {
    notes.push({ message: `the Problems listing shows the first ${String(waiting.open.length)} questions an agent opened without an answer: the rest are not shown`, textKey: 'questionsTruncated', textArgs: { shown: waiting.open.length } });
  }
  const problems: Problem[] = [];
  // An answered question is a closed row: the page lists none of them, and the rule counts them where it counts its own.
  for (const question of waiting.closedRows) {
    const closed = wikiProblem('open-question', question.uid, {
      ...none, closed: true, sentence: question.text, text: { code: 'agentQuestion' },
      place: { label: question.text, href: entityPageAddress(question.kind, question.uid), key: question.uid },
      entity: null,
      answer: { kind: question.kind, uid: question.uid },
    }, input.settings, notes);
    if (closed !== undefined) problems.push(closed);
  }
  for (const question of waiting.open) {
    const target = question.about === null ? null : {
      label: question.about.label, href: entityPageAddress(question.about.kind, question.about.uid), key: question.about.key,
    } satisfies ProblemLink;
    const problem = wikiProblem('open-question', question.uid, {
      ...none,
      // The agent's words are quoted as it wrote them; the row's sentence says what to do about them.
      sentence: question.text, text: { code: 'agentQuestion' },
      // The place is the question's own page; the entity is the one it asks about, on its page.
      place: { label: question.text, href: entityPageAddress(question.kind, question.uid), key: question.uid },
      entity: target,
      answer: { kind: question.kind, uid: question.uid },
    }, input.settings, notes);
    if (problem !== undefined) problems.push(problem);
  }
  return problems;
}

export async function listProblems(input: ProblemInput): Promise<ProblemListing> {
  const out: Problem[] = [];
  const notes: ProblemNote[] = [];
  const add = (problem: Problem | undefined): void => { if (problem !== undefined) out.push(problem); };
  const read = await graphKnowledgePages(input.graph, pageOpinionKinds(input.manifest, declaredKindReads(input.manifest)));
  const pages = read.pages.filter(isPage);
  const byId = new Map(pages.map((page) => [page.id, page] as const));
  // Every finding is kept: two passages of one table row stand on the same line, and one message would hide the other
  // (the twelfth review). Only an exact repeat — the same kind, message and place — is dropped.
  const seenFinding = new Set<string>();
  for (const finding of [...input.findings, ...read.findings]) {
    // A finding in the manifest is the manifest's own rule; every other finding keeps the kind it carries.
    const kind = (finding.kind ?? (finding.file === KINDS_FILE ? 'manifest' : 'unreadable-file')) as ProblemKind;
    const key = `${finding.file}:${finding.line}:${kind}:${finding.message}`;
    if (seenFinding.has(key)) continue;
    seenFinding.add(key);
    // A finding the reader words itself carries its own code; a check's own words are data, said inside one sentence.
    const text: ProblemText = finding.textKey === undefined
      ? { code: 'checkFinding', args: { message: finding.message } }
      : { code: finding.textKey as ProblemTextCode, args: finding.textArgs ?? {} };
    add(wikiProblem(kind, key, {
      ...none, text, file: finding.file, line: finding.line, ...(finding.source === undefined ? {} : { source: finding.source }),
    }, input.settings, notes));
  }
  for (const miss of input.unplaced ?? []) {
    const file = miss.file;
    const entity = { label: miss.title, href: sourceAddress(null, miss.file), key: miss.id };
    add(wikiProblem('unplaced', `${miss.kind}:${miss.slug}`, { ...none, target: miss.slug, text: miss.text, file, entity }, input.settings, notes));
  }
  // Grounds and links that name nothing.
  const seen = new Set<string>();
  for (const page of pages) {
    for (const statement of page.statements) {
      for (const target of [...statement.grounds, ...statement.mentions]) {
        if (target.startsWith('question:') || target.startsWith('correction:')) continue;
        const key = `${page.id}\u0000${statement.id}\u0000${target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const resolution = await input.resolve(`madarch:${target}`);
        if (resolution.state === 'broken') {
          add(wikiProblem('broken-link', key, {
            ...none, page: page.id, pageTitle: page.title, statement: statement.id, sentence: statement.text, target,
            text: brokenLinkText(resolution.why), file: page.file, line: statement.line,
            evidence: [{ label: target, href: null, key: target }],
          }, input.settings, notes));
        }
      }
    }
  }
  // Grounds that are gone from the code or the documents since a page was written.
  if (input.repository === undefined) {
    if (pages.length > 0) notes.push({ message: 'the pages name no single code repository, so grounds that disappeared from the code are not looked for', textKey: 'noSingleRepository' });
  } else if (pages.length > 0) {
    const changes = await changedGrounds({ commit: input.repository.commit });
    for (const change of changes) {
      if (change.status !== 'removed') continue;
      const page = byId.get(change.page);
      if (page === undefined) continue;
      const duplicate = out.some((p) => p.kind === 'broken-link' && p.page === change.page && p.statement === change.statement && p.target === change.ground);
      if (duplicate) continue;
      add(wikiProblem('ground-removed', `${page.id}\u0000${change.statement}\u0000${change.ground}`, {
        ...none, page: page.id, pageTitle: page.title, statement: change.statement, sentence: change.text, target: change.ground,
        text: { code: 'groundRemoved', args: { ground: change.ground, repository: input.repository.name } }, file: page.file, line: change.line,
        evidence: [{ label: change.ground, href: null, key: change.ground }],
      }, input.settings, notes));
    }
  }
  // The questions an agent opened and nobody answered yet (ALX-3472): a fill that abstained left one on an entity, and
  // the person who can answer it finds the agent's own words here, beside the run's card that asked it.
  for (const problem of waitingQuestionProblems(input, notes)) out.push(problem);
  out.push(...(input.extraProblems ?? []));
  const dismissed = input.dismissed ?? new Set<string>();
  // A rule the manifest switched off is not on the page, whichever section judged it; a problem whose rule the
  // manifest does not declare at all is a note of its section, never a row the page cannot explain.
  const declared = input.settings.rules;
  const kept = out.filter((problem) => !dismissed.has(problem.id) && declared[problem.rule] !== undefined && declared[problem.rule]?.enabled !== false);
  const order: Record<string, number> = { correction: 0, 'open-question': 1, 'ground-removed': 2, 'broken-link': 3, unplaced: 4, 'unreadable-file': 5, manifest: 6 };
  kept.sort((a, b) => Number(a.closed) - Number(b.closed) || (order[a.kind] ?? 9) - (order[b.kind] ?? 9) || byCodePoint(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || byCodePoint(a.target ?? '', b.target ?? '') || byCodePoint(a.rule, b.rule));
  const sections = { code: 0, documents: 0, wiki: 0 } as Record<ProblemSection, number>;
  for (const problem of kept) sections[problem.section] += 1;
  const byRule = new Map<string, Problem[]>();
  for (const problem of kept) {
    const rows = byRule.get(problem.rule);
    if (rows === undefined) byRule.set(problem.rule, [problem]);
    else rows.push(problem);
  }
  const sectionOrder: readonly ProblemSection[] = ['code', 'documents', 'wiki'];
  const categories: ProblemCategory[] = [...byRule.entries()].map(([rule, rows]) => {
    const first = rows[0]!;
    const setting = declared[rule]!;
    return {
      rule, kind: first.kind, section: first.section, sonar: first.sonar, severity: first.severity,
      count: rows.length, open: rows.filter((problem) => !problem.closed).length, closed: rows.filter((problem) => problem.closed).length,
      label: { ...setting.label },
    };
  }).sort((a, b) => sectionOrder.indexOf(a.section) - sectionOrder.indexOf(b.section) || byCodePoint(a.rule, b.rule));
  return { problems: kept, categories, sections, open: kept.filter((p) => !p.closed).length, closed: kept.filter((p) => p.closed).length, dismissed: out.filter((problem) => dismissed.has(problem.id)).length, notes };
}

// ---- the scoped tasks of answers (madarch-m38l.14) ------------------------------------------

/** One scope of a task, as it is stored and as a reader says it. */
