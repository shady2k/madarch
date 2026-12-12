/**
 * The bindings of the surface rules to the code that states them and to the test
 * that proves them (ALX-3693, ALX-3698, the owner's and the Architect's decision of
 * 11.12.2026).
 *
 * A rule of the one operation registry says something about code, and a rule a reader
 * believes without a test that fails when the code moves is decoration. The bindings
 * are the machine-readable link between the three:
 *
 *   rule id  →  symbol/file (for example `src/operations/graph.ts#graphSearch`)
 *            →  one executable test (its file and the name of its case)
 *
 * `.architecture/operation-bindings.json` holds them; this rule holds the file to the
 * code and to the test run:
 *
 * - a surface rule the file does not bind is refused, and so is a binding for a rule
 *   that is not one of the surface rules: the file is the whole link, not a sample;
 * - a symbol the module does not export is refused (a renamed or deleted function
 *   cannot keep its binding);
 * - a test file that is not a `*.test.ts` under `test/` is refused, and a test file
 *   is a file the run selects: `testFiles` of the runner lists every `*.test.ts`
 *   under `test/`, and the sharded suite and the slow-file jobs run all of them, so a
 *   bound test is a test CI runs — not a name in a file nobody executes;
 * - a case the file does not hold, or one marked `skip` or `todo`, is refused: the
 *   bound case is the one that runs.
 *
 * A binding is thus honest without a reader's faith: the symbol exists where the rule
 * says, and the case runs in the suite. `bun scripts/check-architecture.ts
 * --run-bindings` runs the bound cases themselves, one at a time, and is the proof a
 * release runs once; the drift check above is what every `bun run check` pays for.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSync } from '@swc/core';
import { testFiles } from '../../run-tests.js';
import { absolutePathOf, repositoryRoot } from './sources.js';
import { orderedViolations, type ArchitectureViolation } from './violation.js';

/** The rule this module states: a surface rule is bound to a symbol and to a test that runs. */
export const BINDING_RULE = 'operation-bindings' as const;

/** The file the bindings are written in, as a path from the repository root. */
export const BINDING_LIST = '.architecture/operation-bindings.json';

/**
 * The surface rules of the one operation registry: every rule the binding file must
 * bind. A rule here is a sentence about the registry that a case can refuse.
 */
export const SURFACE_RULES: readonly string[] = [
  'graph-search-pinned-text',
  'one-operation-surface',
  'operation-bindings',
  'operation-discovery-contract',
  'operation-registry-source',
  'operation-wire-contract',
  'plugin-local-operation-surface',
  'plugin-local-run-operation',
  'plugin-stdio-network-none',
  'plugin-stdio-operation-surface',
];

/** One binding: a rule, the symbol that states it, and the case that proves it. */
export interface RuleBinding {
  readonly rule: string;
  /** `path#Name`: the module from the repository root, and the export the rule is about. */
  readonly symbol: string;
  readonly test: { readonly file: string; readonly name: string };
}

/** The file as it reads: the bindings, or the refusal that says why it cannot be read. */
export interface BindingFile {
  readonly rules: readonly RuleBinding[];
  readonly refusal: string | undefined;
}

/** Read `.architecture/operation-bindings.json` under `root`, refusing a shape no check can read. */
export function readBindings(root: string): BindingFile {
  const path = absolutePathOf(root, BINDING_LIST);
  if (!existsSync(path)) {
    return { rules: [], refusal: `${path}:1: the bindings of the surface rules are missing; every surface rule is bound to its symbol and its test in ${BINDING_LIST}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { rules: [], refusal: `${path}:1: the bindings cannot be read: ${(error as Error).message}` };
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray((parsed as { rules?: unknown }).rules)) {
    return { rules: [], refusal: `${path}:1: the bindings are an object with a "rules" array, and this file is not` };
  }
  const rules: RuleBinding[] = [];
  for (const entry of (parsed as { rules: unknown[] }).rules) {
    const refusal = bindingShape(entry);
    if (refusal !== undefined) return { rules: [], refusal: `${path}:1: ${refusal}` };
    rules.push(entry as RuleBinding);
  }
  return { rules, refusal: undefined };
}

function bindingShape(entry: unknown): string | undefined {
  if (entry === null || typeof entry !== 'object') return `a binding is an object, and this entry is ${JSON.stringify(entry)}`;
  const held = entry as Record<string, unknown>;
  for (const field of ['rule', 'symbol'] as const) {
    if (typeof held[field] !== 'string' || (held[field] as string).trim() === '') return `a binding names its ${field} as a non-empty string`;
  }
  const test = held['test'];
  if (test === null || typeof test !== 'object') return `the binding of ${String(held['rule'])} names its test as an object with a file and a name`;
  const named = test as Record<string, unknown>;
  for (const field of ['file', 'name'] as const) {
    if (typeof named[field] !== 'string' || (named[field] as string).trim() === '') return `the binding of ${String(held['rule'])} names the test's ${field} as a non-empty string`;
  }
  return undefined;
}

/** One symbol a module exports, read from the syntax tree. */
function exportsSymbol(root: string, file: string, name: string): boolean {
  const path = absolutePathOf(root, file);
  if (!existsSync(path)) return false;
  let tree: unknown;
  try {
    tree = parseSync(readFileSync(path, 'utf8'), { syntax: 'typescript', tsx: file.endsWith('.tsx'), decorators: true });
  } catch {
    return false;
  }
  const body = (tree as { body?: unknown[] }).body;
  if (!Array.isArray(body)) return false;
  for (const statement of body) {
    if (statement === null || typeof statement !== 'object') continue;
    const node = statement as Record<string, unknown>;
    if (node['type'] !== 'ExportDeclaration') continue;
    const declaration = node['declaration'] as Record<string, unknown> | undefined;
    if (declaration !== undefined && declaresName(declaration, name)) return true;
    for (const specifier of (node['specifiers'] as Record<string, unknown>[] | undefined) ?? []) {
      const exported = specifier['exported'] as Record<string, unknown> | undefined;
      if (exported !== undefined && exported['value'] === name) return true;
      const local = specifier['local'] as Record<string, unknown> | undefined;
      if (exported === undefined && local !== undefined && local['value'] === name) return true;
    }
  }
  return false;
}

function declaresName(declaration: Record<string, unknown>, name: string): boolean {
  const identifier = declaration['identifier'] as Record<string, unknown> | undefined;
  if (identifier !== undefined && identifier['value'] === name) return true;
  const id = declaration['id'] as Record<string, unknown> | undefined;
  if (id !== undefined && id['value'] === name) return true;
  for (const declarator of (declaration['declarations'] as Record<string, unknown>[] | undefined) ?? []) {
    const held = declarator['id'] as Record<string, unknown> | undefined;
    if (held !== undefined && held['value'] === name) return true;
  }
  return false;
}

/**
 * The cases a test file declares: the ones it marks skipped or todo, and the environment
 * variable a `skipIf` condition reads, when it reads one.
 *
 * `test.skip`/`test.todo`/`test.failing` are declarations that the case does not run.
 * `test.skipIf(<condition>)('name', …)` is a condition, and a condition that reads an
 * environment variable means the case runs only where that variable is set — so the
 * case is a declared skip wherever the suite does not set it. A condition that reads
 * no environment variable is the machine's own probe: the suite's jobs provide the
 * machine (the sandbox's wrapper sets `MADARCH_SANDBOX_REQUIRED=1`, so a runner that
 * cannot confine a plugin fails a required case instead of skipping it), and the gate
 * leaves that question to the job.
 */
interface TestCase {
  readonly skipped: boolean;
  /** The environment variables a `skipIf` condition reads. */
  readonly env: readonly string[];
}

function testCases(root: string, file: string): Map<string, TestCase> {
  const cases = new Map<string, TestCase>();
  const path = absolutePathOf(root, file);
  if (!existsSync(path)) return cases;
  let tree: unknown;
  try {
    tree = parseSync(readFileSync(path, 'utf8'), { syntax: 'typescript', tsx: file.endsWith('.tsx'), decorators: true });
  } catch {
    return cases;
  }
  // A module constant read from the environment, by name: `const ACCEPTANCE = process.env['MADARCH_…'] === '1'`.
  const envOf = new Map<string, string[]>();
  for (const statement of ((tree as { body?: unknown[] }).body ?? [])) {
    if (statement === null || typeof statement !== 'object') continue;
    const node = statement as Record<string, unknown>;
    if (node['type'] !== 'VariableDeclaration') continue;
    for (const declaration of (node['declarations'] as Record<string, unknown>[] | undefined) ?? []) {
      const id = declaration['id'] as Record<string, unknown> | undefined;
      const init = declaration['init'];
      if (id?.['type'] !== 'Identifier' || typeof id['value'] !== 'string') continue;
      const names = environmentNames(init);
      if (names.length > 0) envOf.set(id['value'], names);
    }
  }
  const register = (callee: Record<string, unknown> | undefined, nameArgs: readonly Record<string, unknown>[], condition: unknown): void => {
    if (callee === undefined) return;
    const base = callee['type'] === 'MemberExpression' ? callee['object'] as Record<string, unknown> | undefined : callee;
    if (base === undefined || base['type'] !== 'Identifier' || (base['value'] !== 'test' && base['value'] !== 'it')) return;
    const modifier = callee['type'] === 'MemberExpression' ? String((callee['property'] as Record<string, unknown> | undefined)?.['value'] ?? '') : '';
    const first = (nameArgs[0]?.['expression'] as Record<string, unknown> | undefined) ?? nameArgs[0];
    const name = first?.['type'] === 'StringLiteral' && typeof first['value'] === 'string' ? first['value'] : undefined;
    if (name === undefined) return;
    cases.set(name, {
      skipped: modifier === 'skip' || modifier === 'todo' || modifier === 'failing' || modifier === 'fail' ||
        (modifier === 'skipIf' && (condition as { type?: string; value?: boolean } | undefined)?.type === 'BooleanLiteral' && (condition as { value: boolean }).value) ||
        (modifier === 'if' && (condition as { type?: string; value?: boolean } | undefined)?.type === 'BooleanLiteral' && !(condition as { value: boolean }).value),
      env: modifier === 'skipIf' || modifier === 'if' ? environmentNames(condition, envOf) : [],
    });
  };
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) walk(item); return; }
    if (value === null || typeof value !== 'object') return;
    const node = value as Record<string, unknown>;
    if (node['type'] === 'CallExpression') {
      const callee = node['callee'] as Record<string, unknown> | undefined;
      const args = (node['arguments'] as Record<string, unknown>[] | undefined) ?? [];
      // `test.skipIf(condition)('name', …)`: the case is the outer call, the condition the inner one's argument.
      if (callee?.['type'] === 'CallExpression') {
        const condition = ((callee['arguments'] as Record<string, unknown>[] | undefined) ?? [])[0];
        register(callee['callee'] as Record<string, unknown> | undefined, args, (condition?.['expression'] as unknown) ?? condition);
      } else {
        register(callee, args, undefined);
      }
    }
    for (const [key, entry] of Object.entries(node)) {
      if (key === 'span' || key === 'ctxt' || key === 'parent') continue;
      walk(entry);
    }
  };
  walk(tree);
  return cases;
}

/** The environment variables a condition reads, directly or through a module constant that reads them. */
function environmentNames(value: unknown, constants: ReadonlyMap<string, readonly string[]> = new Map()): string[] {
  const names = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (node === null || typeof node !== 'object') return;
    const held = node as Record<string, unknown>;
    if (held['type'] === 'MemberExpression') {
      const object = held['object'] as Record<string, unknown> | undefined;
      const property = held['property'] as Record<string, unknown> | undefined;
      // `process.env.NAME` and `process.env['NAME']` both read one variable.
      const envObject = object?.['type'] === 'MemberExpression' ? object['object'] as Record<string, unknown> | undefined : undefined;
      const endsEnvironment = object?.['type'] === 'Identifier' && object['value'] === 'env'
        ? false : envObject?.['type'] === 'Identifier' && envObject['value'] === 'process'
        && (object?.['property'] as Record<string, unknown> | undefined)?.['value'] === 'env';
      if (endsEnvironment) {
        const name = property?.['type'] === 'Identifier' && property['value'] !== 'env' ? property['value'] : undefined;
        if (typeof name === 'string') names.add(name);
        const computed = property?.['type'] === 'Computed' ? (property['expression'] as Record<string, unknown> | undefined) : undefined;
        if (computed?.['type'] === 'StringLiteral' && typeof computed['value'] === 'string') names.add(computed['value']);
      }
    }
    if (held['type'] === 'Identifier' && typeof held['value'] === 'string') {
      for (const name of constants.get(held['value']) ?? []) names.add(name);
    }
    for (const [key, entry] of Object.entries(held)) {
      if (key === 'span' || key === 'ctxt' || key === 'parent') continue;
      walk(entry);
    }
  };
  walk(value);
  return [...names];
}

/** The environment variables the CI jobs set: a workflow file or the script a workflow runs, as text. */
function ciEnvironment(root: string): Set<string> {
  const names = new Set<string>();
  const files: string[] = [];
  const workflows = absolutePathOf(root, '.github/workflows');
  if (existsSync(workflows)) {
    for (const entry of readdirSync(workflows)) if (entry.endsWith('.yml') || entry.endsWith('.yaml')) files.push(join('.github/workflows', entry));
  }
  const wrapper = 'scripts/plugin-sandbox-cgroup.sh';
  if (existsSync(absolutePathOf(root, wrapper))) files.push(wrapper);
  for (const file of files) {
    const text = readFileSync(absolutePathOf(root, file), 'utf8');
    for (const match of text.matchAll(/([A-Z][A-Z0-9_]{2,})\s*[=:]\s*\S/gu)) names.add(match[1]!);
  }
  return names;
}

/**
 * Every violation of the binding rule at `root`: a surface rule without a binding, a
 * binding of a rule that does not exist, a symbol the module does not export, a test
 * file the run does not select, and a case the file does not hold or marks skipped.
 */
export function bindingViolations(root: string, file: BindingFile = readBindings(root), rules: readonly string[] = SURFACE_RULES): ArchitectureViolation[] {
  if (file.refusal !== undefined) return [{ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: file.refusal }];
  const found: ArchitectureViolation[] = [];
  const bound = new Set(file.rules.map((binding) => binding.rule));
  for (const rule of rules) {
    if (!bound.has(rule)) found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${rule}: the rule is bound to neither a symbol nor a test` });
  }
  const selected = new Set(existsSync(absolutePathOf(root, 'test')) ? testFiles(root) : []);
  for (const binding of file.rules) {
    if (!rules.includes(binding.rule)) {
      found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${binding.rule}: the binding names a rule that does not exist` });
      continue;
    }
    const cut = binding.symbol.lastIndexOf('#');
    if (cut <= 0 || cut === binding.symbol.length - 1) {
      found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${binding.rule}: the symbol ${binding.symbol} is not written as <file>#<export>` });
      continue;
    }
    const module = binding.symbol.slice(0, cut);
    const name = binding.symbol.slice(cut + 1);
    if (!exportsSymbol(root, module, name)) {
      found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${binding.rule}: ${module} exports no ${name}` });
    }
    if (!selected.has(binding.test.file)) {
      found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${binding.rule}: ${binding.test.file} is not a test file the run selects` });
      continue;
    }
    const cases = testCases(root, binding.test.file);
    const held = cases.get(binding.test.name);
    if (held === undefined) {
      found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${binding.rule}: ${binding.test.file} holds no case "${binding.test.name}"` });
      continue;
    }
    if (held.skipped) {
      found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${binding.rule}: the case "${binding.test.name}" in ${binding.test.file} is skipped or todo` });
      continue;
    }
    if (held.env.length > 0) {
      const unset = held.env.filter((name) => !ciEnvironment(root).has(name));
      if (unset.length > 0) {
        found.push({ rule: BINDING_RULE, file: BINDING_LIST, line: 1, symbol: `${binding.rule}: the case "${binding.test.name}" in ${binding.test.file} runs only where ${unset.join(', ')} is set, and no CI job sets it` });
      }
    }
  }
  return orderedViolations(found);
}

/**
 * The commands that run one bound case of its own: the proof a binding names a case
 * that passes, for `--run-bindings`. A test file's preload and its own fixtures are
 * the runner's, so the command is the runner's own invocation with the case named.
 */
export function bindingCommands(file: BindingFile) {
  return file.rules.map(({ rule, test }) => {
    const pattern = [...test.name].map(char => '\\^$.*+?()[]{}|'.includes(char) ? '\\' + char : char).join('');
    return { rule, name: test.name, file: test.file, argv: [
      process.execPath, 'test', `./${test.file}`, '--timeout=60000', `--test-name-pattern=^${pattern}$`,
    ] };
  });
}

/** The bindings the repository states, for a caller that runs them. */
export function repositoryBindings(root: string = repositoryRoot()): BindingFile {
  return readBindings(root);
}
