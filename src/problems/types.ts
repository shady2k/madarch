/**
 * What the Problems page holds (madarch-m38l.19): one shape for the three
 * sections the page shows — the code, the documents and the wiki — and one
 * taxonomy for how serious a problem is. A rule is data (its id, the Sonar
 * kind, the severity it starts with and the threshold it reads); the engine
 * reads that data, so a product changes a threshold in its manifest instead
 * of changing this module.
 */

/** The section of the page a problem belongs to. */
export type ProblemSection = 'code' | 'documents' | 'wiki';

/** The kind of finding, in the words of the SonarQube taxonomy. */
export type SonarKind = 'vulnerability' | 'bug' | 'code-smell' | 'security-hotspot';

/** How serious a finding is. */
export type ProblemSeverity = 'blocker' | 'critical' | 'major' | 'minor' | 'info';

export const SONAR_KINDS: readonly SonarKind[] = ['vulnerability', 'bug', 'code-smell', 'security-hotspot'];
export const PROBLEM_SEVERITIES: readonly ProblemSeverity[] = ['blocker', 'critical', 'major', 'minor', 'info'];

/** A link the page shows: a place or an entity, with the wiki address that opens it when there is one. */
export interface ProblemLink {
  readonly label: string;
  /** The wiki address; null for a place the wiki cannot open (a source file of a product, say). */
  readonly href: string | null;
  /** The graph key or page id the link names, when it names one. */
  readonly key: string | null;
}

/** One problem, before it is given its stable id. */
export interface ProblemDraft {
  readonly section: ProblemSection;
  readonly rule: string;
  readonly kind: string;
  readonly sonar: SonarKind;
  readonly severity: ProblemSeverity;
  readonly closed: boolean;
  /**
   * The problem's own sentence as a code and its values: the engine stores no English sentence, and the wiki says it in
   * the reader's language (`loop.problemText.<code>` in the app's locales).
   */
  readonly text: ProblemText;
  readonly file: string;
  readonly line: number | null;
  readonly page: string | null;
  readonly pageTitle: string | null;
  readonly statement: string | null;
  readonly sentence: string | null;
  readonly target: string | null;
  readonly place: ProblemLink;
  readonly entity: ProblemLink | null;
  readonly evidence: readonly ProblemLink[];
  readonly by: { name: string; email: string; verified: string } | null;
  readonly at: string | null;
  readonly source?: string;
  /** The key the problem's id is built from: stable while the problem is the same one. */
  readonly identity: string;
  /** What pressing «Создать задачу» opens a task on; absent where the page offers no task. */
  readonly scope?: ProblemScope;
  /** The finding in the reader's own words, per language: what the task opened for it says it is. */
  readonly words?: Readonly<Record<'en' | 'ru', string>>;
}

/** The task a problem was opened as, as the Problems page finds it: the task's own words and its page. */
export interface ProblemTaskLink {
  /** The stable id of the problem the task was opened from. */
  readonly problem: string;
  /** The task entity's stable uid. */
  readonly uid: string;
  readonly title: string;
  /** The task's page, as the app answers it. */
  readonly href: string;
}

/** The place a created task changes, in the task format's own words. */
export type ProblemScope =
  | { readonly type: 'file'; readonly path: string }
  | { readonly type: 'symbol'; readonly key: string }
  | { readonly type: 'lines'; readonly path: string; readonly start: number; readonly end: number };

/** What a rule reads, as the manifest names it: a predicate the engine implements, plus its parameters. */
export type RuleParams = Readonly<Record<string, string | number | boolean | readonly string[]>>;

/**
 * A rule's data, as the product's manifest writes it: the predicate the engine runs, the kind of
 * finding it makes, how serious it is, the section it belongs to, and what the page offers on it.
 * The engine keeps no rule of its own: it keeps predicates, and a manifest keys them to rules.
 */
interface RuleDefinition {
  /** The name of the engine's implementation that reads the facts; the manifest chooses which rules run. */
  readonly predicate: string;
  readonly kind: string;
  readonly sonar: SonarKind;
  readonly severity: ProblemSeverity;
  readonly section: ProblemSection;
  readonly action: 'task' | 'none';
  readonly label: { readonly en: string; readonly ru: string };
  /** The rule's own parameters (the debt marker, the secret names a product declares, …), never the engine's. */
  readonly params?: RuleParams;
  /** False leaves the rule declared but not run; absent means true. */
  readonly enabled?: boolean;
}

/** One rule as the manifest declares it: its id is the key of `problems.rules`. */
export type RuleSetting = RuleDefinition;

/** A rule with its id, as the engine runs it. */
export interface RuleSpec extends RuleDefinition {
  readonly id: string;
}

/** The thresholds the rules read; a product's manifest may lower or raise them. */
export interface ProblemThresholds {
  readonly largeFileLines: number;
  readonly hotspotLines: number;
  readonly hotspotCommits: number;
  readonly hotspotScore: number;
}

export interface ProblemSettings {
  /** Every rule the product declares, by id, with the predicate the engine runs for it. */
  readonly rules: Readonly<Record<string, RuleSetting>>;
  readonly thresholds: ProblemThresholds;
}

export const DEFAULT_THRESHOLDS: ProblemThresholds = {
  // A file a person cannot hold in their head is a file of its own finding. 600 lines is the starter set's line.
  largeFileLines: 600,
  // A change hotspot is both big and often changed: 200 lines, 10 commits and a size × churn score of 10,000.
  hotspotLines: 200,
  hotspotCommits: 10,
  hotspotScore: 10_000,
};

/**
 * A note beside a listing, as the engine's English words and as a key and its values: the app says
 * `loop.problemNote.<textKey>` with `textArgs`, and `message` is the fallback (madarch-8bdc.2.5).
 */
export interface ProblemNote {
  readonly message: string;
  readonly textKey?: string;
  readonly textArgs?: Record<string, string | number>;
}

/**
 * A sentence of the Problems page, as the message code the engine sends and the values it fills: the wiki builds the
 * sentence from its locales, so a reader reads it in their language and the engine holds no English sentence.
 */
export interface ProblemText {
  readonly code: ProblemTextCode;
  readonly args?: Readonly<Record<string, string | number>>;
}

/**
 * Every sentence the Problems page can say, as the code of `loop.problemText.<code>` in the app's locales: the engine
 * sends a code and its values, and a code outside this list does not compile (madarch-64o5.92).
 */
export const PROBLEM_TEXT_CODES = [
  'agentQuestion', 'brokenLinkEmpty', 'brokenLinkNoDocument', 'brokenLinkNoEntity', 'brokenLinkNoPath', 'brokenLinkNoSection',
  'checkFinding', 'configDeclaredSecret', 'configDevValue', 'configSecret', 'consistencyFinding',
  'cycleFiles', 'cycleModules', 'deadExport', 'debt', 'dependencyDeclaredUnused', 'dependencyUsedUndeclared',
  'documentAmbiguous', 'documentContradiction', 'documentStale', 'documentUndocumented', 'documentUndocumentedWhy',
  'evidenceStale', 'evidenceUnavailable', 'evidenceContentMissing', 'evidenceTargetInvalid', 'evidenceSupportAmbiguous', 'evidenceSupportMissing', 'evidenceSupportContested',
  'groundRemoved', 'hotspot', 'largeFile', 'operationWithoutRoute', 'routeOutsideAuthContract', 'routeOutsideAuthGroup',
  'routeWithoutOperation', 'sqlInput', 'unplacedCorrection', 'unplacedQuestion',
] as const;

export type ProblemTextCode = (typeof PROBLEM_TEXT_CODES)[number];

/** The stable id of a problem: its rule and identity, never its position in a list. */
export const problemId = (rule: string, identity: string): string => `${rule}\u0000${identity}`;

export const defaultSettings = (): ProblemSettings => ({ rules: {}, thresholds: { ...DEFAULT_THRESHOLDS } });
