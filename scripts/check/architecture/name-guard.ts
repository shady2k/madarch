/**
 * The names a page may draw with only grow by the owner's decision (ALX-2784, PR B): the components a template may name,
 * the renderers a diagram may open on, the renderer ids the app offers a reader, the modules that render a diagram, the
 * formats the `/render/diagram` request takes and the formats the read worker dispatches on (ALX-2806, findings 6 and 7).
 *
 * `bun scripts/check-architecture.ts --base-guard` reads those sets as the merge base states them and as the branch states
 * them. A name the branch leaves out is fine — this change removes the self-written `entity-relations` renderer — and a
 * name it adds fails the build unless a commit of the branch carries a line naming that entry and its type:
 *
 *   Owner-decision: add the renderer "erd" for a database's entity relationship diagram
 *
 * A line approves only the pair it states (ALX-2806, finding 7): the entry's kind's word and its name stand together as one
 * explicit pair, an approving act opens the claim before it, and neither a negation nor a comparison stands in the way — a
 * phrase that compares one pair with another approves the compared one alone (`add the component "panel", compared with
 * renderer "custom"` approves the component), and a name with no kind's word of its own is no pair (`add the renderer
 * "standard" but not "custom"` approves no renderer named custom). `add the component custom; existing renderer archify
 * stays` approves the component and not a renderer named custom, and `do not add the renderer custom` approves nothing. A
 * line that names another entry, or no type at all, does not pass: the decision covers the entry it
 * names, nothing else ("Decision 0033, item 4": rules change only in a commit that carries the owner's decision). A base
 * that states none of the sets is not a base to compare with — the guard is being introduced — and nothing is reported as
 * gained from it.
 *
 * The sets are read from the tree that declares them, not from a list written for the guard: a component joins
 * `src/page-contract/schema.ts`, a renderer the product's `DIAGRAM_RENDERER_NAMES`, a choice the app's `TABS`, a
 * rendering module the app's `diagram-panes/` folder, a format the `queryRequests` contract and the read worker's dispatch —
 * its comparisons and the cases of a switch on the same field. A registry that renames or reorders its entries changes no
 * name and passes. A set stated as a spread the guard cannot read — a value from another module, a call — is a diagnostic
 * of its own (ALX-2806, finding 6): a declaration the guard cannot read is never a green result, and a declaration the base
 * states that the branch leaves unreadable is one too.
 *
 * The renderer names are cross-checked against the registry that is their authority (ALX-2806, finding 6): the app's
 * tabs, its rendering modules, the `/render/diagram` contract and the read worker's dispatch may state a subset of
 * `DIAGRAM_RENDERER_NAMES` — `echarts` is a product's engine the wiki opens no tab for — and no name the registry does
 * not hold.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-api';
import { repositoryRoot } from './sources.js';

/** The kinds of name a page draws with: what a template names, what a picture draws on, what a reader chooses, and what renders. */
export const GUARDED_KINDS = ['component', 'renderer', 'selection', 'rendering-entry'] as const;
export type GuardedKind = typeof GUARDED_KINDS[number];

/**
 * The words an owner's decision states for a kind: the entry's own name must stand beside one of them, so "add the
 * component "diagram"" approves a component and nothing else.
 */
const KIND_WORDS: Readonly<Record<GuardedKind, readonly string[]>> = {
  component: ['component'],
  renderer: ['renderer'],
  selection: ['renderer', 'selection'],
  'rendering-entry': ['rendering entry', 'rendering pane', 'pane'],
};

/** The words that refuse the entry a claim names: an owner who forbids a name approves no other (ALX-2806, finding 7). */
const NEGATIONS = /\b(?:not|never|no|neither|without|refuse[ds]?|deny|denied|reject(?:ed|s)?|drop(?:ped|s)?|remove[ds]?|avoid)\b/iu;

/** The act an approval states: a claim that only describes an entry ("existing renderer archify stays") approves nothing (ALX-2806, finding 7). */
const AFFIRMATIONS = /\b(?:add|allow|approve|introduce|register|permit|accept|include|enable|grant)(?:ed|s|d)?\b/iu;

/** One name, and the place in the tree that states it. */
export interface GuardedName {
  readonly kind: GuardedKind;
  /** The repository-relative file that states the name. */
  readonly file: string;
  readonly name: string;
  /** The 1-based line the name stands on in the file, or 1 for a file that is itself the entry. */
  readonly line: number;
}

/** One set of names: the file that declares it and how a reader finds them there. */
export interface GuardedSet {
  readonly kind: GuardedKind;
  readonly file: string;
  /** The declaration's name in the file; absent for a folder whose files are the entries. */
  readonly declaration?: string;
  /** The property a declaration's array of objects states the name in (`TABS` names each renderer in `id`). */
  readonly property?: string;
  /** A file name that marks the folder's entries, and strips to the entry's name. */
  readonly suffix?: string;
  /** How the file states its names, for the two entry points that are no plain array (ALX-2806, finding 6). */
  readonly reader?: 'declaration' | 'render-formats' | 'dispatch-formats';
}

/** The sets, in the order their files stand in the repository. */
export const GUARDED_SETS: readonly GuardedSet[] = [
  { kind: 'component', file: 'src/page-contract/schema.ts', declaration: 'COMPONENT_NAMES' },
  { kind: 'renderer', file: 'src/product/manifest/kinds.ts', declaration: 'DIAGRAM_RENDERER_NAMES' },
  { kind: 'renderer', file: 'src/server/knowledge-contract.ts', reader: 'render-formats' },
  { kind: 'renderer', file: 'src/graph/read-worker.ts', reader: 'dispatch-formats' },
  { kind: 'selection', file: 'wiki/app/src/components/diagram.tsx', declaration: 'TABS', property: 'id' },
  { kind: 'rendering-entry', file: 'wiki/app/src/components/diagram-panes', suffix: '-pane.tsx' },
];

export interface NameGuardReport {
  readonly root: string;
  /** The commit the branch is compared against. */
  readonly base: string;
  /** False when the base states none of the sets, so nothing can have been gained from it. */
  readonly baseHasSets: boolean;
  /** The names the branch states that the base does not. */
  readonly added: readonly GuardedName[];
  /** The `Owner-decision:` lines the branch carries. */
  readonly decisions: readonly string[];
  /** The added names no decision names. */
  readonly unapproved: readonly GuardedName[];
  /** The sets the guard cannot read, and the names a point of the tree states that the registry does not hold. */
  readonly errors: readonly string[];
}

/** Runs git in the repository and answers its standard output, or throws with what git said. */
function git(root: string, args: readonly string[]): string {
  try {
    // A branch may carry many commits, and a body is not small: the report is read whole, so the buffer is not the
    // platform's default megabyte.
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const stderr = (error as { stderr?: string | Buffer }).stderr;
    const said = stderr === undefined ? '' : `: ${stderr.toString().trim()}`;
    throw new Error(`git -C ${root} ${args.join(' ')} failed${said}`);
  }
}

/** The commit the branch is compared against: the merge base with origin/main, or the one named. */
export function guardBase(root: string, base?: string): string {
  if (base !== undefined) return git(root, ['rev-parse', '--verify', `${base}^{commit}`]).trim();
  try {
    return git(root, ['merge-base', 'HEAD', 'origin/main']).trim();
  } catch (error) {
    throw new Error(`${(error as Error).message}\n  the guard compares the branch with origin/main and could not find its merge base: fetch origin/main (git fetch origin main) or name the base with --base <commit>`);
  }
}

/** A set as one file states it: the names the guard reads, and what it could not read. */
export interface ReadNames {
  readonly names: readonly { readonly name: string; readonly line: number }[];
  /** The place the guard could not read, in the words a reader of the report needs. */
  readonly unsupported?: string;
  readonly unsupportedLine?: number;
}

const lineOf = (tree: ts.SourceFile, node: ts.Node): number => tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;

/** The names an array literal holds: its string elements, or the string property of its object elements, spreads resolved. */
function arrayNames(tree: ts.SourceFile, array: ts.ArrayLiteralExpression, property: string | undefined, seen: Set<string> = new Set()): ReadNames {
  const names: { name: string; line: number }[] = [];
  for (const element of array.elements) {
    if (ts.isSpreadElement(element)) {
      const spreadArray = arrayOf(element.expression);
      const spreadIdentifier = ts.isIdentifier(element.expression) ? element.expression.text : undefined;
      if (spreadArray !== undefined && (spreadIdentifier === undefined || !seen.has(spreadIdentifier))) {
        const held = arrayNames(tree, spreadArray, property, spreadIdentifier === undefined ? seen : new Set([...seen, spreadIdentifier]));
        names.push(...held.names);
        if (held.unsupported !== undefined) return { names, unsupported: held.unsupported };
        continue;
      }
      const declared = spreadIdentifier === undefined ? undefined : declaredArray(tree, spreadIdentifier);
      if (declared !== undefined && !seen.has(spreadIdentifier!)) {
        const held = arrayNames(tree, declared, property, new Set([...seen, spreadIdentifier!]));
        names.push(...held.names);
        if (held.unsupported !== undefined) return { names, unsupported: held.unsupported };
        continue;
      }
      return {
        names,
        unsupported: `the set spreads \`${element.expression.getText(tree)}\`, which this guard cannot read: state the names in the array, as a literal or as a constant array of this file`,
      };
    }
    if (property === undefined) {
      if (ts.isStringLiteralLike(element)) names.push({ name: element.text, line: lineOf(tree, element) });
      else return { names, unsupported: `the set states \`${element.getText(tree)}\`, which this guard cannot read as a name: state every name as a string literal` };
      continue;
    }
    if (!ts.isObjectLiteralExpression(element)) {
      return { names, unsupported: `the set states \`${element.getText(tree)}\`, which this guard cannot read as a name: state every name in an object literal with "${property}" as a string` };
    }
    let stated = false;
    for (const entry of element.properties) {
      if (!ts.isPropertyAssignment(entry) || !ts.isIdentifier(entry.name) || entry.name.text !== property) continue;
      if (!ts.isStringLiteralLike(entry.initializer)) {
        return { names, unsupported: `the set states "${property}" as \`${entry.initializer.getText(tree)}\`, which this guard cannot read as a name: state it as a string literal` };
      }
      names.push({ name: entry.initializer.text, line: lineOf(tree, entry.initializer) });
      stated = true;
    }
    if (!stated) return { names, unsupported: `the set states \`${element.getText(tree)}\`, which names no "${property}": state every entry's name as a string, so the guard reads the name the app reads` };
  }
  return { names };
}

/**
 * The array a declaration's initializer holds (`as const`, a `satisfies` check and parentheses are the same array), or
 * undefined when the initializer is no array literal.
 */
function arrayOf(initializer: ts.Expression): ts.ArrayLiteralExpression | undefined {
  let expression: ts.Expression = initializer;
  while (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isParenthesizedExpression(expression) || ts.isTypeAssertionExpression(expression)) {
    expression = expression.expression;
  }
  return ts.isArrayLiteralExpression(expression) ? expression : undefined;
}

/** The array a constant of the same file declares (`const BASE = ['a']; export const NAMES = [...BASE, 'b']`), resolved by name. */
function declaredArray(tree: ts.SourceFile, name: string): ts.ArrayLiteralExpression | undefined {
  let found: ts.ArrayLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (found !== undefined) return;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer !== undefined) {
      found = arrayOf(node.initializer);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** The names the `'render a diagram'` request states its format in (`format: z.enum(['likec4', 'mermaid', 'archify'])`). */
function renderFormatNames(tree: ts.SourceFile): ReadNames | undefined {
  let request: ts.ObjectLiteralExpression | undefined;
  const findRequest = (node: ts.Node): void => {
    if (request !== undefined) return;
    if (ts.isPropertyAssignment(node) && ts.isStringLiteralLike(node.name) && node.name.text === 'render a diagram') {
      let held: ts.Expression = node.initializer;
      while (ts.isCallExpression(held) || ts.isAsExpression(held) || ts.isParenthesizedExpression(held)) held = ts.isCallExpression(held) ? held.arguments[0] ?? held : held.expression;
      if (ts.isObjectLiteralExpression(held)) request = held;
      return;
    }
    ts.forEachChild(node, findRequest);
  };
  findRequest(tree);
  if (request === undefined) return undefined;
  let format: ts.Expression | undefined;
  for (const property of (request as ts.ObjectLiteralExpression).properties) {
    if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'format') format = property.initializer;
  }
  if (format === undefined) return { names: [], unsupported: "the request 'render a diagram' states no `format`: the guard reads the formats it takes from its `format` field" };
  let array: ts.ArrayLiteralExpression | undefined;
  const findEnum = (node: ts.Node): void => {
    if (array !== undefined) return;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'enum') {
      const argument = node.arguments[0];
      if (argument !== undefined) array = arrayOf(argument);
      return;
    }
    ts.forEachChild(node, findEnum);
  };
  findEnum(format);
  if (array === undefined) return { names: [], unsupported: "the request 'render a diagram' states its `format` as something other than a `z.enum` of names: the guard reads the enum's names" };
  return arrayNames(tree, array, undefined);
}

/**
 * The formats the read worker branches on (`asked.request.format === 'mermaid'`; a `!==` spells the answer's fallback,
 * which names no format of its own; a `switch` on the same field names the formats of its cases). The dispatch is read
 * whole (ALX-2806, finding 6). Every strict equality comparison and switch case on the dispatch field must state a
 * string literal, even alongside comparisons the guard can already read.
 */
function dispatchFormatNames(tree: ts.SourceFile): ReadNames | undefined {
  const names: { name: string; line: number }[] = [];
  let unsupported: string | undefined;
  let unsupportedLine: number | undefined;
  /** Whether an expression reads the request's `format` field, the subject of every branch of the dispatch. */
  const isFormat = (node: ts.Node): boolean =>
    (ts.isPropertyAccessExpression(node) && node.name.text === 'format') || (ts.isIdentifier(node) && node.text === 'format');
  const readFormat = (expression: ts.Expression, context: string): void => {
    if (ts.isStringLiteralLike(expression)) {
      names.push({ name: expression.text, line: lineOf(tree, expression) });
    } else if (unsupported === undefined) {
      unsupported = `the dispatch ${context} \`${expression.getText(tree)}\`, which this guard cannot read as a name: state the format as a string literal`;
      unsupportedLine = lineOf(tree, expression);
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      if (isFormat(node.left)) readFormat(node.right, 'compares `format` with');
      else if (isFormat(node.right)) readFormat(node.left, 'compares `format` with');
    }
    if (ts.isSwitchStatement(node) && isFormat(node.expression)) {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isDefaultClause(clause)) continue;
        readFormat(clause.expression, 'switches on `format` with the case');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  if (names.length === 0 && unsupported === undefined) return undefined;
  // A set holds each name once: a comparison and a case naming the same format state one format.
  const unique: { name: string; line: number }[] = [];
  for (const one of names) if (!unique.some((held) => held.name === one.name)) unique.push(one);
  return unsupported === undefined ? { names: unique } : { names: unique, unsupported, unsupportedLine };
}

/**
 * The names a source file declares for a set. A declaration the file does not hold is no name set at all: the caller
 * answers what that means for the base and for the branch. A declaration the guard cannot read is a `ReadNames` with
 * `unsupported`, never an empty set (ALX-2806, finding 6).
 */
export function declaredNames(source: string, file: string, set: GuardedSet): ReadNames | undefined {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (set.reader === 'render-formats') return renderFormatNames(tree);
  if (set.reader === 'dispatch-formats') return dispatchFormatNames(tree);
  if (set.declaration === undefined) return undefined;
  let found: ReadNames | undefined;
  const visit = (node: ts.Node): void => {
    if (found === undefined && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === set.declaration && node.initializer !== undefined) {
      const array = arrayOf(node.initializer);
      found = array === undefined
        ? { names: [], unsupported: `\`${set.declaration}\` is not an array literal: state the names in the array so the guard reads the set the app reads` }
        : arrayNames(tree, array, set.property);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** The entries a folder's file names state, and the line each stands on (the file itself). */
export function folderNames(names: readonly string[], set: GuardedSet): { name: string; line: number }[] {
  const suffix = set.suffix ?? '';
  return names
    .filter((name) => name.endsWith(suffix) && !name.startsWith('.'))
    .map((name) => ({ name, line: 1 }));
}

function namesAt(root: string, commit: string, set: GuardedSet): ReadNames | undefined {
  if (set.declaration === undefined && set.reader === undefined) {
    let listing: string;
    try {
      listing = git(root, ['ls-tree', '--name-only', commit, '--', `${set.file}/`]);
    } catch {
      return undefined;
    }
    const files = listing.split('\n').map((one) => one.trim()).filter((one) => one !== '').map((one) => one.slice(one.lastIndexOf('/') + 1));
    return files.length === 0 ? undefined : { names: folderNames(files, set) };
  }
  let text: string;
  try {
    text = git(root, ['show', `${commit}:${set.file}`]);
  } catch {
    return undefined;
  }
  return declaredNames(text, set.file, set);
}

function namesOfBranch(root: string, set: GuardedSet): ReadNames | undefined {
  const path = resolve(root, set.file);
  if (set.declaration === undefined && set.reader === undefined) {
    return existsSync(path) ? { names: folderNames(readdirSync(path), set) } : undefined;
  }
  return existsSync(path) ? declaredNames(readFileSync(path, 'utf8'), set.file, set) : undefined;
}

/** The registry that is the authority for a renderer's name: the product's own `DIAGRAM_RENDERER_NAMES`. */
const REGISTRY_SET = GUARDED_SETS.find((set) => set.declaration === 'DIAGRAM_RENDERER_NAMES')!;

/**
 * The names of the tree's diagram entry points beside the registry they belong to (ALX-2806, finding 6): the app's tabs,
 * its rendering modules, the `/render/diagram` contract and the read worker's dispatch state the renderers of the registry
 * and no other.
 */
export function diagramNameProblems(root: string): string[] {
  const registry = namesOfBranch(root, REGISTRY_SET);
  if (registry === undefined) return [];
  if (registry.unsupported !== undefined) return [`${resolve(root, REGISTRY_SET.file)}:1: ${registry.unsupported}`];
  const known = new Set(registry.names.map((one) => one.name));
  const stated = [...known].join(', ');
  const problems: string[] = [];
  for (const set of GUARDED_SETS) {
    // A component is no renderer: the registry is the door of the picture, and the other sets name a form of it.
    if (set === REGISTRY_SET || set.kind === 'component') continue;
    const held = namesOfBranch(root, set);
    if (held === undefined) continue;
    if (held.unsupported !== undefined) problems.push(`${resolve(root, set.file)}:${held.unsupportedLine ?? 1}: ${held.unsupported}`);
    for (const one of held.names) {
      const name = set.suffix === undefined ? one.name : one.name.slice(0, -set.suffix.length);
      if (known.has(name)) continue;
      const what = set.kind === 'selection' ? 'the renderer choice' : set.kind === 'rendering-entry' ? 'the rendering module' : 'the renderer';
      problems.push(`${resolve(root, set.file)}:${String(one.line)}: ${what} "${one.name}" names no renderer the product declares, and ${REGISTRY_SET.file} states ${stated}`);
    }
  }
  return problems;
}

/** Every `Owner-decision:` line a commit of the branch range carries, trimmed of its prefix. */
function decisionsBetween(root: string, base: string): string[] {
  // git answers the commits whose body states a decision, so a long history is neither read nor buffered to find them.
  const bodies = git(root, ['log', '--fixed-strings', '--grep=Owner-decision:', '--format=%B', `${base}..HEAD`]);
  const decisions: string[] = [];
  for (const line of bodies.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('Owner-decision:')) continue;
    const decision = trimmed.slice('Owner-decision:'.length).trim();
    if (decision !== '') decisions.push(decision);
  }
  return decisions;
}

/** The words that may stand between a kind's word and its name: an article, a conjunction and the quotes around the name (ALX-2806, finding 7). */
const LIST_JOINERS = new Set(['the', 'a', 'an', 'and', 'also', 'plus']);

/** Whether a stretch of a claim holds nothing but the pair's own words: ` and the ` and `"` do, ` for ` does not. */
function joinsPairs(text: string): boolean {
  return text.replace(/["'`]/gu, ' ').split(/[^A-Za-z]+/u).filter((word) => word !== '').every((word) => LIST_JOINERS.has(word.toLowerCase()));
}

/** The words that compare one entry with another: a pair the act reaches through one of them is described, not approved (ALX-2806, finding 7). */
const COMPARISONS = /\b(?:compared?|comparing|comparison|unlike|similar|versus|vs|than|instead|rather|opposed)\b/iu;

/**
 * Whether a decision approves this entry: the entry's kind's word and its name stand as one explicit pair, an approving act
 * opens the claim before it, and neither a negation nor a comparison stands in the way (ALX-2806, finding 7). A claim ends
 * at a semicolon, a line break or a sentence's full stop, so `add the component custom; existing renderer archify stays`
 * approves the component and never a renderer named custom, and a refusal in one entry's claim leaves the next entry's
 * claim its own. `add the component "panel", compared with renderer "custom"` describes the renderer instead of approving
 * it, and `add the renderer "standard" but not "custom"` names no renderer named custom at all, where
 * `add the component "panel" and the renderer "custom"` approves both pairs it lists.
 */
export function decisionNames(decision: string, addition: GuardedName): boolean {
  const escaped = addition.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const named = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`, 'u');
  const acts = new RegExp(AFFIRMATIONS.source, 'giu');
  const words = KIND_WORDS[addition.kind];
  const everyKindWord = [...new Set(Object.values(KIND_WORDS).flat())].sort((left, right) => right.length - left.length);
  for (const claim of decision.split(/[;\n]|\.\s+|\.$/u).map((one) => one.trim()).filter((one) => one !== '')) {
    // Every kind's word in the claim, so a kind's claim ends where the next kind's begins.
    const hits: { word: string; start: number; after: number; name?: { start: number; end: number } }[] = [];
    for (const word of everyKindWord) {
      const pattern = new RegExp(`(?:^|[^A-Za-z0-9_-])(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?:[^A-Za-z0-9_-]|$)`, 'giu');
      for (let match = pattern.exec(claim); match !== null; match = pattern.exec(claim)) {
        hits.push({ word, start: match.index, after: match.index + match[0].length });
        pattern.lastIndex = match.index + 1;
      }
    }
    const seen = new Set<string>();
    /** Every kind's word in the claim, ordered as it stands, one hit per span and none inside a longer word's span. */
    const ordered = hits
      .filter((hit) => {
        const key = `${String(hit.start)}:${String(hit.after)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        // `pane` inside `rendering pane` is the longer kind's word, not a word of its own.
        return !hits.some((other) => other.after - other.start > hit.after - hit.start && other.start <= hit.start && other.after >= hit.after);
      })
      .sort((left, right) => left.start - right.start || right.after - left.after);
    // The pair each kind's word states: the name that stands in its own stretch of the claim.
    for (const [index, hit] of ordered.entries()) {
      const end = ordered.slice(index + 1).find((next) => next.start >= hit.after)?.start ?? claim.length;
      const name = named.exec(claim.slice(hit.after, end));
      if (name !== null) hit.name = { start: hit.after + name.index, end: hit.after + name.index + addition.name.length };
    }
    for (const [index, hit] of ordered.entries()) {
      if (!words.includes(hit.word) || hit.name === undefined) continue;
      // The name stands beside its kind's word: an article or a quote may part them, nothing else.
      if (!joinsPairs(claim.slice(hit.after, hit.name.start))) continue;
      const previous = ordered[index - 1];
      // A refusal beside this pair applies even when the nearest act is affirmative.
      if (NEGATIONS.test(claim.slice(previous?.after ?? 0, hit.start)) || NEGATIONS.test(claim.slice(hit.after, hit.name.start))) continue;
      const act = [...claim.slice(0, hit.start).matchAll(acts)].at(-1);
      if (act === undefined) continue;
      const actStart = act.index ?? 0;
      // A negated act governs every pair it introduces. A later act has its own scope after the preceding pair.
      const beforeAct = ordered.findLast(({ after }) => after <= actStart);
      if (NEGATIONS.test(claim.slice(beforeAct?.after ?? 0, actStart))) continue;
      if (COMPARISONS.test(claim.slice(actStart + act[0].length, hit.start))) continue;
      return true;
    }
  }
  return false;
}

/** Reads the sets at the base and on the branch, and the branch's owner decisions. */
export function nameGuard(options: { readonly root?: string; readonly base?: string } = {}): NameGuardReport {
  const root = resolve(options.root ?? repositoryRoot());
  const base = guardBase(root, options.base);
  const added: GuardedName[] = [];
  const errors: string[] = [];
  let baseHasSets = false;
  for (const set of GUARDED_SETS) {
    const before = namesAt(root, base, set);
    if (before === undefined) continue;
    baseHasSets = true;
    if (before.unsupported !== undefined) errors.push(`${resolve(root, set.file)}:${before.unsupportedLine ?? 1}: at ${base}: ${before.unsupported}`);
    const now = namesOfBranch(root, set);
    if (now === undefined) {
      // The base states this set and the branch's file still stands without a declaration the guard can read: a refactor
      // that leaves the guard blind is a diagnostic, never an empty set (ALX-2806, finding 6). A file or folder the branch
      // removes is the set's names left out, which needs no decision.
      const path = resolve(root, set.file);
      if (existsSync(path)) {
        errors.push(`${path}:1: the set \`${set.declaration ?? set.reader ?? set.file}\` is declared at ${base} and this branch states no names the guard can read: state the names, or remove the declaration`);
      }
      continue;
    }
    if (now.unsupported !== undefined) errors.push(`${resolve(root, set.file)}:${now.unsupportedLine ?? 1}: ${now.unsupported}`);
    const held = new Set(before.names.map((one) => one.name));
    for (const one of now.names) {
      if (one.name === '' || held.has(one.name)) continue;
      added.push({ kind: set.kind, file: set.file, name: one.name, line: one.line });
    }
  }
  const decisions = baseHasSets ? decisionsBetween(root, base) : [];
  const unapproved = added.filter((addition) => !decisions.some((decision) => decisionNames(decision, addition)));
  errors.push(...diagramNameProblems(root));
  // One place, one problem: a set the per-set loop cannot read and the same set in the cross-check say the same thing.
  return { root, base, baseHasSets, added, decisions, unapproved, errors: [...new Set(errors)] };
}

/** True when the branch gained no name the owner did not approve, and every set it states can be read. */
export function nameGuardPasses(report: NameGuardReport): boolean {
  return report.unapproved.length === 0 && report.errors.length === 0;
}

/** What the guard has to say, one problem per line, each naming the file, the line and the name. */
export function nameGuardProblemLines(report: NameGuardReport): string[] {
  const where = (entry: GuardedName): string => `${resolve(report.root, entry.file)}:${String(entry.line)}`;
  return [
    ...report.unapproved.map((entry) =>
      `${where(entry)}: the ${entry.kind} "${entry.name}" joined the page's drawing names since ${report.base}, and no commit of this branch carries "Owner-decision:" naming it: a name a page draws with grows only by the owner's decision, which names the entry and its type`,
    ),
    ...report.errors,
  ];
}

/** The line a passing run prints. */
export function nameGuardSummary(report: NameGuardReport): string {
  if (!report.baseHasSets) return `architecture: the drawing names are introduced by this branch (no set at ${report.base})`;
  const approved = report.added.length - report.unapproved.length;
  return `architecture: ${String(report.added.length)} drawing name${report.added.length === 1 ? '' : 's'} gained since ${report.base}${approved === 0 ? '' : `, ${String(approved)} by the owner's decision`}`;
}
