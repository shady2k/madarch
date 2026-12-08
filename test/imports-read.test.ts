/**
 * The imports reader (decision 0035, items 3, 8, 15 and 24; task madarch-o0eq.6): a repository's TypeScript and JavaScript files,
 * as the graph holds them, become the import edges a reader follows — which file imports which, and which package it names —
 * each edge carrying the place of the import, so the same file pair imported twice is two edges.
 *
 * The reader is judged on a fixture that holds one file per import form: a default, a named and a namespace import, a
 * side-effect import, a type-only import, a re-export, a require, a dynamic import, a tsconfig path and a package. An
 * unresolvable relative specifier is a problem with its place, and the file's other imports are still read.
 */
import { describe, expect, test } from 'bun:test';
import { readRepository, type ImportRecord } from '../plugins/imports/read.js';

/** The fixture's files: one user per import form, its target, and the tsconfig the path form resolves with. */
const FILES: Record<string, string> = {
  'tsconfig.json': `{
  // The repository's own resolution: a path alias and a base the relative rules never see.
  "compilerOptions": { "baseUrl": ".", "paths": { "@app/*": ["src/*"] } }
}`,
  'src/default-user.ts': "import value from './default-target.js';\n",
  'src/named-user.ts': "import { one, two as second } from './named-target.js';\n",
  'src/namespace-user.ts': "import * as ns from './namespace-target.js';\n",
  'src/side-effect-user.ts': "import './side-effect-target.js';\n",
  'src/type-user.ts': "import type { Shape } from './type-target.js';\n",
  'src/re-export-user.ts': "export { reexported } from './re-export-target.js';\nexport * from './star-target.js';\nexport type { Reexported } from './type-target.js';\n",
  'src/require-user.ts': "const required = require('./require-target.js');\n",
  'src/dynamic-user.ts': "const loaded = import('./dynamic-target.js');\n",
  'src/package-user.ts': "import { readFile } from 'node:fs';\nimport graphql from 'graphql';\nimport sub from '@scope/pkg/sub';\n",
  'src/paths-user.ts': "import { helper } from '@app/helper.js';\n",
  'src/index-user.ts': "import './folder';\n",
  'src/extension-user.ts': "import './component.js';\nimport './esm-target.mjs';\nimport './cjs-target.cjs';\n",
  'src/default-target.ts': 'export default 1;\n',
  'src/named-target.ts': 'export const one = 1;\nexport const two = 2;\n',
  'src/namespace-target.ts': 'export const member = 1;\n',
  'src/side-effect-target.ts': 'export {};\n',
  'src/type-target.ts': 'export type Shape = { id: number };\nexport type Reexported = { id: number };\n',
  'src/re-export-target.ts': 'export const reexported = 1;\n',
  'src/star-target.ts': 'export const star = 1;\n',
  'src/require-target.ts': 'module.exports = { required: 1 };\n',
  'src/dynamic-target.ts': 'export const dynamic = 1;\n',
  'src/helper.ts': 'export const helper = 1;\n',
  'src/folder/index.ts': 'export const folder = 1;\n',
  'src/component.tsx': 'export const Component = (): null => null;\n',
  'src/esm-target.mts': 'export const esm = 1;\n',
  'src/cjs-target.cts': 'export const cjs = 1;\n',
};

/** One line of the fixture, with the place the import opens at. */
function line(path: string, needle: string): { line: number; column: number; lineEnd: number } {
  const lines = FILES[path]!.split('\n');
  const at = lines.findIndex((entry) => entry.includes(needle));
  if (at < 0) throw new Error(`the fixture ${path} holds no line with ${JSON.stringify(needle)}`);
  return { line: at + 1, column: lines[at]!.indexOf(needle) + 1, lineEnd: at + 1 };
}

/** The edge as the test reads it: the file pair or the package, and the place and attributes that tell it apart. */
function edgeOf(record: ImportRecord): Record<string, unknown> {
  return {
    from: record.from,
    to: record.to.kind === 'file' ? record.to.path : `package:${record.to.name}`,
    line: record.line,
    column: record.column,
    lineEnd: record.lineEnd,
    specifier: record.specifier,
    form: record.form,
    ...(record.names === undefined ? {} : { names: record.names }),
    ...(record.typeOnly === true ? { typeOnly: true } : {}),
  };
}

/** The repository the reader reads: every fixture file, keyed by its path. */
const REPOSITORY = {
  repository: 'app',
  files: Object.keys(FILES),
  texts: new Map(Object.entries(FILES)),
  blobs: new Map(Object.keys(FILES).map((path) => [path, `blob-${path}`])),
};

describe('the imports reader', () => {
  test('it reads one edge per import form, with the specifier, the place, the kind and the names as written', async () => {
    const read = await readRepository(REPOSITORY);
    expect(read.problems).toEqual([]);
    const byPlace = (left: Record<string, unknown>, right: Record<string, unknown>): number => `${String(left['from'])}:${String(left['line'])}:${String(left['column'])}`.localeCompare(`${String(right['from'])}:${String(right['line'])}:${String(right['column'])}`) || String(left['to']).localeCompare(String(right['to']));
    const edges = read.records.map(edgeOf).sort(byPlace);
    const expected = [
      { from: 'src/default-user.ts', to: 'src/default-target.ts', ...line('src/default-user.ts', 'import value'), specifier: './default-target.js', form: 'static', names: ['default'] },
      { from: 'src/named-user.ts', to: 'src/named-target.ts', ...line('src/named-user.ts', 'import { one'), specifier: './named-target.js', form: 'static', names: ['one', 'two'] },
      { from: 'src/namespace-user.ts', to: 'src/namespace-target.ts', ...line('src/namespace-user.ts', 'import * as ns'), specifier: './namespace-target.js', form: 'static', names: ['*'] },
      { from: 'src/side-effect-user.ts', to: 'src/side-effect-target.ts', ...line('src/side-effect-user.ts', "import './side-effect"), specifier: './side-effect-target.js', form: 'static' },
      { from: 'src/type-user.ts', to: 'src/type-target.ts', ...line('src/type-user.ts', 'import type'), specifier: './type-target.js', form: 'type', names: ['Shape'], typeOnly: true },
      { from: 'src/re-export-user.ts', to: 'src/re-export-target.ts', ...line('src/re-export-user.ts', 'export { reexported'), specifier: './re-export-target.js', form: 're-export', names: ['reexported'] },
      { from: 'src/re-export-user.ts', to: 'src/star-target.ts', ...line('src/re-export-user.ts', 'export * from'), specifier: './star-target.js', form: 're-export', names: ['*'] },
      { from: 'src/re-export-user.ts', to: 'src/type-target.ts', ...line('src/re-export-user.ts', 'export type { Reexported'), specifier: './type-target.js', form: 're-export', names: ['Reexported'], typeOnly: true },
      { from: 'src/require-user.ts', to: 'src/require-target.ts', ...line('src/require-user.ts', 'require('), specifier: './require-target.js', form: 'require' },
      { from: 'src/dynamic-user.ts', to: 'src/dynamic-target.ts', ...line('src/dynamic-user.ts', "import('./dynamic"), specifier: './dynamic-target.js', form: 'dynamic' },
      { from: 'src/package-user.ts', to: 'package:node:fs', ...line('src/package-user.ts', "import { readFile }"), specifier: 'node:fs', form: 'static', names: ['readFile'] },
      { from: 'src/package-user.ts', to: 'package:graphql', ...line('src/package-user.ts', "import graphql"), specifier: 'graphql', form: 'static', names: ['default'] },
      { from: 'src/package-user.ts', to: 'package:@scope/pkg', ...line('src/package-user.ts', "import sub"), specifier: '@scope/pkg/sub', form: 'static', names: ['default'] },
      { from: 'src/paths-user.ts', to: 'src/helper.ts', ...line('src/paths-user.ts', 'import { helper }'), specifier: '@app/helper.js', form: 'static', names: ['helper'] },
      { from: 'src/index-user.ts', to: 'src/folder/index.ts', ...line('src/index-user.ts', "import './folder'"), specifier: './folder', form: 'static' },
      { from: 'src/extension-user.ts', to: 'src/component.tsx', ...line('src/extension-user.ts', "import './component.js'"), specifier: './component.js', form: 'static' },
      { from: 'src/extension-user.ts', to: 'src/esm-target.mts', ...line('src/extension-user.ts', "import './esm-target.mjs'"), specifier: './esm-target.mjs', form: 'static' },
      { from: 'src/extension-user.ts', to: 'src/cjs-target.cts', ...line('src/extension-user.ts', "import './cjs-target.cjs'"), specifier: './cjs-target.cjs', form: 'static' },
    ].sort(byPlace);
    expect(edges).toEqual(expected);
    // One package vertex per name and ecosystem, at the first place that names it, in code point order.
    expect(read.packages.map((one) => one.key)).toEqual([
      { ecosystem: 'node', name: '@scope/pkg' },
      { ecosystem: 'node', name: 'graphql' },
      { ecosystem: 'node', name: 'node:fs' },
    ]);
    expect(read.packages.every((one) => one.evidence.target.key['name'] === 'app' && one.evidence.digest?.startsWith('blob-'))).toBe(true);
  });

  test('an unresolvable relative specifier is a problem with its place, and the other imports of the file are still read', async () => {
    const read = await readRepository({
      repository: 'app',
      files: ['src/a.ts', 'src/util.ts'],
      texts: new Map([
        ['src/a.ts', "import './missing.js';\nimport util from './util.js';\n"],
        ['src/util.ts', 'export default 1;\n'],
      ]),
      blobs: new Map([['src/a.ts', 'blob-a'], ['src/util.ts', 'blob-u']]),
    });
    expect(read.problems).toEqual([
      { repository: 'app', path: 'src/a.ts', line: 1, column: 1, lineEnd: 1, specifier: './missing.js', form: 'static', target: 'src/missing.js', message: 'the relative specifier "./missing.js" resolves to no file of the repository' },
    ]);
    expect(read.records.map(edgeOf)).toEqual([{ from: 'src/a.ts', to: 'src/util.ts', line: 2, column: 1, lineEnd: 2, specifier: './util.js', form: 'static', names: ['default'] }]);
  });

  test('a file the parser refuses is a problem with its place, and the other files are still read', async () => {
    const read = await readRepository({
      repository: 'app',
      files: ['src/broken.ts', 'src/user.ts', 'src/target.ts'],
      texts: new Map([
        ['src/broken.ts', 'export const broken = ;\n'],
        ['src/user.ts', "import target from './target.js';\n"],
        ['src/target.ts', 'export default 1;\n'],
      ]),
      blobs: new Map(),
    });
    expect(read.problems).toEqual([
      { repository: 'app', path: 'src/broken.ts', line: 1, column: 23, lineEnd: 1, specifier: '', form: 'static', message: 'the parser refused the file: Unexpected token (1:22)' },
    ]);
    expect(read.records.map(edgeOf)).toEqual([{ from: 'src/user.ts', to: 'src/target.ts', line: 1, column: 1, lineEnd: 1, specifier: './target.js', form: 'static', names: ['default'] }]);
  });

  test('a source the caller did not hand over is not read, and the texts it did hand over are', async () => {
    const read = await readRepository({
      repository: 'app',
      files: ['src/a.ts', 'src/b.ts'],
      texts: new Map([['src/b.ts', "import a from './a.js';\n"], ['src/a.ts', 'export default 1;\n']]),
      blobs: new Map(),
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map(edgeOf)).toEqual([{ from: 'src/b.ts', to: 'src/a.ts', line: 1, column: 1, lineEnd: 1, specifier: './a.js', form: 'static', names: ['default'] }]);
    const unread = await readRepository({ repository: 'app', files: ['src/a.ts'], texts: new Map(), blobs: new Map() });
    expect(unread.records).toEqual([]);
    expect(unread.problems).toEqual([]);
  });

  test('each file is read in a later event-loop turn than the one before it, and the proof reads no clock', async () => {
    // The reader owes one event-loop turn per file: the host's heartbeat is a timer, so a pass that never yields silences
    // the plugin for as long as it parses, and a pass that yields once for the whole read — or every second file — still
    // silences it for more than one file's parse. A chain of immediates counts the turns of the loop the read runs in,
    // the turn is recorded where each file's text is first asked for, and nothing here reads or waits for the wall.
    const count = 24;
    // Zero-padded, so the order the reader sorts its paths into is this fixture's order too.
    const names = Array.from({ length: count }, (_, at) => `src/m${String(at).padStart(2, '0')}.ts`);
    let turns = 0;
    let ticking = true;
    const turn = (): void => {
      if (!ticking) return;
      turns += 1;
      setImmediate(turn);
    };
    setImmediate(turn);
    // The reader asks each file for its text once, in the order it reads them, so the first ask is where it reads it.
    const readAtTurn = new Map<string, number>();
    const texts = new (class extends Map<string, string> {
      override get(path: string): string | undefined {
        if (!readAtTurn.has(path)) readAtTurn.set(path, turns);
        return super.get(path);
      }
    })(names.map((path) => [path, 'export const one = 1;\n']));
    const progress: [number, number][] = [];
    const read = await readRepository({ repository: 'app', files: names, texts, blobs: new Map() }, (done, total) => progress.push([done, total]));
    expect(progress).toEqual(Array.from({ length: count + 1 }, (_, done) => [done, count]));
    // The last file's own wait opens a turn the read leaves before it answers; let that turn finish before counting stops.
    await new Promise<void>((resolve) => { setImmediate(() => { resolve(); }); });
    ticking = false;
    expect(read.problems).toEqual([]);
    expect(read.records).toEqual([]);
    const turnOf = names.map((path) => {
      const at = readAtTurn.get(path);
      if (at === undefined) throw new Error(`the reader never asked for ${path}`);
      return at;
    });
    // Every file but the first must be read in a strictly later turn than the file before it.
    const notLater = names.slice(1).flatMap((path, at) => turnOf[at + 1]! > turnOf[at]!
      ? []
      : [`${path} was read in turn ${String(turnOf[at + 1])}, not after ${names[at]!} in turn ${String(turnOf[at])}`]);
    expect(notLater).toEqual([]);
  });
});

/** The resolution cases the review named: the repository's own rules, over the graph's files. */
async function read_with(files: Record<string, string>): Promise<Awaited<ReturnType<typeof readRepository>>> {
  return await readRepository({ repository: 'app', files: Object.keys(files), texts: new Map(Object.entries(files)), blobs: new Map() });
}

describe('the repository resolution', () => {
  test('a config that extends an array inherits the alias the base config declares', async () => {
    // TypeScript 5 reads `extends` as a string or as an array; the plugin read only the string, so the alias of a base
    // named in an array stated no path and the import fell through to the package it named.
    const read = await read_with({
      'tsconfig.json': '{"extends":["./tsconfig.base.json"]}',
      'tsconfig.base.json': '{"compilerOptions":{"baseUrl":".","paths":{"@lib/*":["lib/*"]}}}',
      'lib/math.ts': 'export const add = 1;\n',
      'app.ts': "import { add } from '@lib/math';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.to])).toEqual([['@lib/math', { kind: 'file', path: 'lib/math.ts' }]]);
  });

  test('an extends array applies its configs in order, the later one replacing the earlier one\'s aliases', async () => {
    const read = await read_with({
      'tsconfig.json': '{"extends":["./first.json","./second.json"]}',
      'first.json': '{"compilerOptions":{"baseUrl":".","paths":{"@x/*":["first/*"],"@base/*":["base/*"]}}}',
      'second.json': '{"compilerOptions":{"baseUrl":".","paths":{"@x/*":["second/*"]}}}',
      'first/x.ts': 'export const first = 1;\n',
      'second/x.ts': 'export const second = 1;\n',
      'base/b.ts': 'export const b = 1;\n',
      'user.ts': "import '@x/x';\nimport '@base/b';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.to])).toEqual([
      ['@x/x', { kind: 'file', path: 'second/x.ts' }],
      ['@base/b', { kind: 'package', name: '@base/b' }],
    ]);
  });

  test('a base config the reader did not read up front is fetched from its pinned blob when the compiler asks for it', async () => {
    // What `main.ts` hands the reader: the sources and the `tsconfig*.json`/`package.json` files it read, while a base
    // config under another name stands in the pinned set unread. The compiler asks for it by name, and the reader must
    // fetch that text through the pinned blob instead of letting the alias fall through to a package.
    const pinned: Record<string, string> = {
      'tsconfig.json': '{"extends":["./config/base.json"]}',
      'config/base.json': '{"compilerOptions":{"baseUrl":"..","paths":{"@lib/*":["lib/*"]}}}',
      'lib/math.ts': 'export const add = 1;\n',
      'app.ts': "import { add } from '@lib/math';\n",
    };
    const read = await readRepository({
      repository: 'app',
      files: Object.keys(pinned),
      texts: new Map([['tsconfig.json', pinned['tsconfig.json']!], ['app.ts', pinned['app.ts']!], ['lib/math.ts', pinned['lib/math.ts']!]]),
      blobs: new Map(),
      readTexts: async (paths) => new Map(paths.flatMap((path) => pinned[path] === undefined ? [] : [[path, pinned[path]!]])),
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.to])).toEqual([['@lib/math', { kind: 'file', path: 'lib/math.ts' }]]);
  });

  test('the mode the import is written in decides, and one mode never answers for the other', async () => {
    // `moduleResolution: node16/nodeNext` reads a specifier in the mode of the place it is written: an ECMAScript file
    // needs the extension it will import at run time, while a CommonJS `require` resolves an extensionless path. Two
    // files of one folder name the same specifier, so an answer cached without the mode would answer for both.
    const read = await read_with({
      'tsconfig.json': '{"compilerOptions":{"module":"nodenext"}}',
      'src/user.mts': "import './target';\nimport './target.js';\n",
      'src/user.cts': "import target = require('./target');\n",
      'src/target.ts': 'export const target = 1;\n',
    });
    expect(read.records.map((record) => [record.from, record.specifier, record.to])).toEqual([
      ['src/user.cts', './target', { kind: 'file', path: 'src/target.ts' }],
      ['src/user.mts', './target.js', { kind: 'file', path: 'src/target.ts' }],
    ]);
    expect(read.problems.map((problem) => [problem.path, problem.specifier, problem.target])).toEqual([
      ['src/user.mts', './target', 'src/target'],
    ]);
  });

  test('a relative specifier that climbs out of the repository never comes back through the resolver root', async () => {
    // The compiler resolves in a root of its own, and that root is a folder name like any other: a written path that
    // leaves the repository must be refused before it is handed over, never folded back inside by that name.
    const read = await read_with({
      'user.ts': "import '../repository/target';\n",
      'target.ts': 'export const target = 1;\n',
    });
    expect(read.records).toEqual([]);
    expect(read.problems.map((problem) => [problem.specifier, problem.target])).toEqual([['../repository/target', '../repository/target']]);
  });

  test('the baseUrl of the config nearest the importer answers a bare name', async () => {
    const read = await read_with({
      'tsconfig.json': '{"compilerOptions":{"baseUrl":"src"}}',
      'src/lib/math.ts': 'export const add = 1;\n',
      'src/user.ts': "import { add } from 'lib/math';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.to])).toEqual([['lib/math', { kind: 'file', path: 'src/lib/math.ts' }]]);
  });

  test('a folder\'s package entry precedes its index file', async () => {
    const read = await read_with({
      'src/dir/package.json': '{"main":"./entry.js"}',
      'src/dir/index.ts': 'export const index = 1;\n',
      'src/dir/entry.ts': 'export const entry = 1;\n',
      'src/user.ts': "import './dir';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => record.to)).toEqual([{ kind: 'file', path: 'src/dir/entry.ts' }]);
  });

  test('the best matching path alias is the exact one, then the longest prefix, and no less specific one replaces it', async () => {
    const read = await read_with({
      'tsconfig.json': '{"compilerOptions":{"paths":{"f*bar":["./wrong.ts"],"foo/*":["./right.ts"]}}}',
      'right.ts': 'export const right = 1;\n',
      'wrong.ts': 'export const wrong = 1;\n',
      'user.ts': "import 'foo/bar';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => record.to)).toEqual([{ kind: 'file', path: 'right.ts' }]);

    const failed = await read_with({
      'tsconfig.json': '{"compilerOptions":{"paths":{"foo/*":["./missing/*"],"f*":["./wrong.ts"]}}}',
      'wrong.ts': 'export const wrong = 1;\n',
      'user.ts': "import 'foo/bar';\n",
    });
    expect(failed.records.map((record) => record.to)).toEqual([{ kind: 'package', name: 'foo' }]);
  });


  test('a folder package.json types precede its main', async () => {
    const read = await read_with({
      'src/dir/package.json': '{"main":"./entry.js","types":"./index.d.ts"}',
      'src/dir/entry.js': 'module.exports = 1;\n',
      'src/dir/index.d.ts': 'export declare const value: number;\n',
      'src/user.ts': "import './dir';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => record.to)).toEqual([{ kind: 'file', path: 'src/dir/index.d.ts' }]);
  });

  test('inherited paths are anchored at the child\'s effective baseUrl', async () => {
    const read = await read_with({
      'tsconfig.base.json': '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["lib/*"]}}}',
      'child/tsconfig.json': '{"extends":"../tsconfig.base.json","compilerOptions":{"baseUrl":"."}}',
      'child/lib/x.ts': 'export const x = 1;\n',
      'child/user.ts': "import '@/x';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.to])).toEqual([['@/x', { kind: 'file', path: 'child/lib/x.ts' }]]);
  });

  test('a config without baseUrl does not resolve a bare name to a file at the repository root', async () => {
    const read = await read_with({
      'tsconfig.json': '{}',
      'util.ts': 'export const util = 1;\n',
      'src/user.ts': "import util from 'util';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => record.to)).toEqual([{ kind: 'package', name: 'util' }]);
  });

  test('a child alias resolves against the baseUrl it inherits', async () => {
    const read = await read_with({
      'tsconfig.base.json': '{"compilerOptions":{"baseUrl":"src"}}',
      'tsconfig.json': '{"extends":"./tsconfig.base.json","compilerOptions":{"paths":{"@app/*":["*"]}}}',
      'src/foo.ts': 'export const foo = 1;\n',
      'src/user.ts': "import '@app/foo';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.to])).toEqual([['@app/foo', { kind: 'file', path: 'src/foo.ts' }]]);
  });

  test('a child paths replaces the inherited paths rather than merging them', async () => {
    const read = await read_with({
      'tsconfig.base.json': '{"compilerOptions":{"paths":{"@old/*":["src/old/*"]}}}',
      'tsconfig.json': '{"extends":"./tsconfig.base.json","compilerOptions":{"paths":{"@new/*":["src/new/*"]}}}',
      'src/old/x.ts': 'export const old = 1;\n',
      'src/new/x.ts': 'export const fresh = 1;\n',
      'src/user.ts': "import '@old/x';\nimport '@new/x';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.to])).toEqual([
      ['@old/x', { kind: 'package', name: '@old/x' }],
      ['@new/x', { kind: 'file', path: 'src/new/x.ts' }],
    ]);
  });

  test('a specifier that names a file outside the repository is unresolved, never redirected inside it', async () => {
    const read = await read_with({
      'secret.ts': 'export const secret = 1;\n',
      'a.ts': "import secret from '../secret';\n",
    });
    expect(read.records).toEqual([]);
    expect(read.problems.map((problem) => [problem.specifier, problem.target])).toEqual([['../secret', '../secret']]);
  });

  test('the parser reads a TypeScript assertion as TypeScript, not as JSX', async () => {
    const read = await read_with({
      'src/x.ts': 'export default 1;\n',
      'src/user.ts': "import x from './x.js';\nconst y = <number>1;\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => record.to)).toEqual([{ kind: 'file', path: 'src/x.ts' }]);
  });

  test('a .jsx specifier may name a .ts source', async () => {
    const read = await read_with({
      'src/x.ts': 'export const x = 1;\n',
      'src/user.ts': "import './x.jsx';\n",
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => record.to)).toEqual([{ kind: 'file', path: 'src/x.ts' }]);
  });

  test('a dynamic import of a constant template literal states its edge', async () => {
    const read = await read_with({
      'src/x.ts': 'export const x = 1;\n',
      'src/user.ts': 'const x = import(`./x.js`);\n',
    });
    expect(read.problems).toEqual([]);
    expect(read.records.map((record) => [record.specifier, record.form, record.to])).toEqual([['./x.js', 'dynamic', { kind: 'file', path: 'src/x.ts' }]]);
  });
});

test('the package pass merges first use without collecting file or package edges', async () => {
  const files = ['a.ts', 'b.ts', 'c.ts'];
  const result = await readRepository({
    repository: 'fixture', files,
    texts: new Map([
      ['a.ts', "import './c.js';\nimport 'pg';"],
      ['b.ts', "import 'pg';"],
      ['c.ts', 'export {};'],
    ]),
    blobs: new Map(),
  }, undefined, 'packages');
  expect(result.records).toEqual([]);
  expect(result.packages).toMatchObject([{ key: { ecosystem: 'node', name: 'pg' }, evidence: { path: 'a.ts', lineStart: 2 } }]);
});
