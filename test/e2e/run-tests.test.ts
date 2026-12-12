#!/usr/bin/env bun
/**
 * `scripts/run-tests.ts` reads `test/slow-files.json` and runs everything else by
 * default (`bun run test`), or only the listed files (`bun run test:slow`). The
 * shard flag is bun's own, so the runner passes the selected files through and
 * forwards `--shard=i/n` unchanged.
 *
 * This test runs the runner on a fixture tree with a stand-in `bun` on PATH, so
 * it proves which files the runner chooses and what it forwards without running
 * any of them. It also proves the sixty-second hang guard: the runner adds
 * `--timeout=60000` when the caller names no timeout of its own and leaves a
 * caller's `--timeout` flag alone (madarch-x9a7.5).
 *
 * The stand-in answers a report the case writes, so the anchor a slow entry
 * declares is proved the way the runner reads it: the anchor's name exactly once
 * as a pass, and at least the cases the entry declares (ALX-3787).
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import { jsonArrayLocations, jsonValueLine } from '../../scripts/json-lines.js';

const RUNNER = join(import.meta.dir, '..', '..', 'scripts', 'run-tests.ts');

const fixture = mkdtempSync(join(tmpdir(), 'madarch-run-tests-'));
const bin = join(fixture, 'bin');
const argsLog = join(fixture, 'bun-args.log');
mkdirSync(join(fixture, 'test'), { recursive: true });
mkdirSync(bin, { recursive: true });
mkdirSync(join(fixture, 'test', 'nested', 'test'), { recursive: true });
for (const name of ['a', 'b', 'c']) {
  writeFileSync(join(fixture, 'test', `${name}.test.ts`), `import { test } from 'bun:test';\ntest('${name}', () => {});\n`);
}
writeFileSync(join(fixture, 'test', 'nested', 'test', 'a.test.ts'), "import { test } from 'bun:test'; test('nested-a', () => { throw new Error('wrong substring selection'); });\n");
writeFileSync(join(fixture, 'test', 'slow-files.json'), JSON.stringify({
  version: 1,
  measuredOn: '2026-11-18',
  files: [{ path: 'test/c.test.ts', seconds: 31, reason: 'green-slow', result: 'green' }],
}, null, 2));
const fakeBun = join(bin, 'bun');
// The stand-in prints whatever report the case hands it on BUN_REPORT, so a case can prove what the runner reads in
// bun's answer without running the file the answer describes.
writeFileSync(fakeBun, `#!/bin/sh\nprintf '%s\\n' "$@" > "$BUN_ARGS_LOG"\n[ -n "$BUN_REPORT" ] && cat "$BUN_REPORT"\nexit "${'${BUN_EXIT:-0}'}"\n`);
chmodSync(fakeBun, 0o755);

afterAll(() => rmSync(fixture, { recursive: true, force: true }));

function run(...args: string[]) {
  return standIn({}, args);
}

/** The same runner with a stand-in bun that answers the given report, and exits with the given status. */
function runReport(report: string, ...args: string[]) {
  const file = join(fixture, 'report.txt');
  writeFileSync(file, report);
  return standIn({ BUN_REPORT: file }, args);
}

function standIn(extra: Record<string, string>, args: readonly string[]) {
  rmSync(argsLog, { force: true });
  const result = Bun.spawnSync([process.execPath, RUNNER, ...args], {
    cwd: fixture,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
      BUN_ARGS_LOG: argsLog,
      ...extra,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const called = existsSync(argsLog) ? readFileSync(argsLog, 'utf8').split('\n').filter(Boolean) : [];
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString(), called };
}

/** The same runner with the machine's own bun, for the cases about what a real child receives. */
function realRun(...args: string[]) {
  rmSync(argsLog, { force: true });
  const result = Bun.spawnSync([process.execPath, RUNNER, ...args], {
    cwd: fixture,
    env: { ...process.env, PATH: process.env['PATH'] ?? '', BUN_ARGS_LOG: argsLog },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test('JSON locations ignore decoy keys, escaped strings and nested punctuation', () => {
  const source = `{
 "nested": {"files": [17]}, "note":"files [,] \\"x\\"",
 "files": [
 {"label":"test/a.test.ts", "nested":{"path":"wrong"},
 "pa\\u0074h": "test/a.test.ts", "array":[{}, [1,2]]},
 null,
 17,
 [true],
 "escaped\\\\end"
 ]}`;
  JSON.parse(source);
  expect(jsonArrayLocations(source)).toEqual([
    {entryLine:4,propertyLines:{label:4,nested:4,path:5,array:5}},
    {entryLine:6,propertyLines:{}}, {entryLine:7,propertyLines:{}},
    {entryLine:8,propertyLines:{}}, {entryLine:9,propertyLines:{}}
  ]);
  expect(jsonArrayLocations('{"files":[]}')).toEqual([]);
  expect(jsonArrayLocations('{"other":[{}]}')).toEqual([]);
});


test('serialized value locations have a fallback', () => {
  expect(jsonValueLine('{\n \"key\": \"value\"}', 'value')).toBe(2);
  expect(jsonValueLine('{}', 'missing')).toBe(1);
});

describe('the test runner', () => {
  test('refuses duplicate paths at the second entry line', () => {
    const manifest = join(fixture, 'test', 'slow-files.json');
    const original = readFileSync(manifest, 'utf8');
    try {
      writeFileSync(manifest, '{"files":[\n {"path":"test/c.test.ts","reason":"green-slow"},\n {"path":"test/c.test.ts","reason":"green-slow"}]}');
      const result = run();
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`${manifest}:3: duplicate slow path test/c.test.ts`);
      expect(result.called).toEqual([]);
    } finally { writeFileSync(manifest, original); }
  });

  test('refuses a cases value that is not a positive whole number', () => {
    const manifest = join(fixture, 'test', 'slow-files.json');
    const original = readFileSync(manifest, 'utf8');
    try {
      for (const [written, named] of [['0', '0'], ['1.5', '1.5'], ['"2"', '2'], ['null', 'null'], ['1e21', '1e+21']] as const) {
        writeFileSync(manifest, `{"files":[\n {"path":"test/c.test.ts","reason":"green-slow","cases":${written}}]}`);
        const result = run('--dry-run');
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(`${manifest}:2: test/c.test.ts names ${named} cases; a required job proves a positive whole number of them that a shell counts`);
        expect(result.called).toEqual([]);
      }
    } finally { writeFileSync(manifest, original); }
  });

  test('only refusal names the absolute test path and manifest location', () => {
    const result = run('--only', 'test/c.test.ts');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(`${join(fixture, 'test/c.test.ts')}:1:`);
  });

  test('single-file timing updates refuse zero or multiple only flags with the right command', () => {
    const target = 'test/single-file-timings.json';
    for (const args of [[], ['--only', 'test/a.test.ts', '--only', 'test/b.test.ts'], ['--only', 'test/a.test.ts', '--only', 'test/a.test.ts']]) {
      const result = run(...args, '--timings='+target, '--update-timings');
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`scripts/plugin-sandbox-cgroup.sh bun run test --only <path> --timings=${target} --update-timings`);
      expect(result.called).toEqual([]);
    }
  });

  test('real Bun single-file timing refresh merges one measurement and preserves other rows', () => {
    const target = join(fixture, 'test/single-file-timings.json');
    const original = { version: 1, files: { 'test/a.test.ts': 99999, 'test/b.test.ts': 1234, 'test/c.test.ts': 5678 } };
    writeFileSync(target, JSON.stringify(original));
    const result = Bun.spawnSync([process.execPath, RUNNER, '--only', 'test/a.test.ts', '--timings='+target, '--update-timings'], { cwd: fixture, env: { ...process.env, PATH: process.env.PATH }, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode).toBe(0);
    const updated = JSON.parse(readFileSync(target, 'utf8'));
    expect(Object.keys(updated.files).sort()).toEqual(Object.keys(original.files).sort());
    expect(updated.files['test/b.test.ts']).toBe(1234);
    expect(updated.files['test/c.test.ts']).toBe(5678);
    expect(updated.files['test/a.test.ts']).not.toBe(99999);
    expect(updated.files['test/a.test.ts']).toBeGreaterThanOrEqual(0);
  });

  test('runs every test file except the slow list by default', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.called[0]).toBe('test');
    expect(result.called).toContain('./test/a.test.ts');
    expect(result.called).toContain('./test/b.test.ts');
    expect(result.called).not.toContain('./test/c.test.ts');
  });

  test('real Bun exact paths and shard manifests select the file, not an overlapping basename', () => {
    const result = Bun.spawnSync([process.execPath, RUNNER, '--only', 'test/a.test.ts', '--shard=1/1', '--timings='+join(fixture,'timings.json'), '--update-timings'], {cwd:fixture,env:{...process.env,PATH:process.env.PATH},stdout:'pipe',stderr:'pipe'});
    expect(result.exitCode).toBe(0);
    const manifest = JSON.parse(readFileSync(join(fixture, 'timings.json'), 'utf8'));
    expect(Object.keys(manifest.files)).toEqual(['test/a.test.ts']);
    expect(manifest.files).not.toHaveProperty('test/nested/test/a.test.ts');
  });


  test('reports the absolute manifest path and the actual entry line for invalid entries', () => {
    const manifest = join(fixture, 'test', 'slow-files.json');
    const original = readFileSync(manifest, 'utf8');
    const cases = [
      { entry: '17', message: 'every slow entry names a "path"' },
      { entry: '{}', message: 'every slow entry names a "path"' },
      { entry: 'null', message: 'every slow entry names a "path"' },
      { entry: '{"path":"test/gone.test.ts","reason":"green-slow"}', message: 'test/gone.test.ts is in the slow list' },
      { entry: '{"path":"test/a.test.ts","reason":"bad"}', message: 'test/a.test.ts names no reason: green-slow, waits-timeout or red-defect' },
    ];
    try {
      for (const { entry, message } of cases) {
        writeFileSync(manifest, '{\n  "note": "punctuation [,]", "other": [],\n  "files": [\n    {"path":"test/c.test.ts","reason":"green-slow","nested":[{}],"label":"a, { [, b"},\n\n    ' + entry + '\n  ], "tail": {}\n}');
        const result = run();
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(`${manifest}:6: ${message}`);
      }
    } finally {
      writeFileSync(manifest, original);
    }
  });

  test('accepts red-defect as a slow-list reason', () => {
    const manifest = join(fixture, 'test', 'slow-files.json');
    const original = readFileSync(manifest, 'utf8');
    try {
      for (const reason of ['red-defect', 'waits-timeout']) {
        writeFileSync(manifest, JSON.stringify({ files: [{ path: 'test/c.test.ts', reason }] }));
        const result = run('--slow');
        expect(result.status).toBe(0);
        expect(result.called).toEqual(['test', './test/c.test.ts', '--timeout=60000']);
      }
    } finally {
      writeFileSync(manifest, original);
    }
  });

  describe('the anchor case a slow entry declares', () => {
    const manifest = join(fixture, 'test', 'slow-files.json');
    const original = readFileSync(manifest, 'utf8');
    const anchor = 'graph.search finds pinned source and its citation survives fill through REST, CLI and bwrap';
    const others = [
      'a missing-kind unit receives no plugin authority',
      'the agent reads with tools',
      'a result past the run cap is kept',
      'a malformed answer with entries that stand publishes those entries',
    ];
    /** Bun's report for one file: its header, one line per case, then the run's summary. A case inside a `describe` is printed as `<the suite> > <the case>`. */
    const report = (names: readonly string[], suite?: string): string => ['bun test v1.4.2', '', 'test/c.test.ts:', ...names.map((name) => `(pass) ${suite === undefined ? '' : `${suite} > `}${name}${name === anchor ? ' [12.34ms]' : ''}`), '', ` ${names.length} pass`, ' 0 fail', `Ran ${names.length} tests across 1 file. [2.50s]`, ''].join('\n');
    const writeManifest = (fields: object): void => {
      writeFileSync(manifest, `{"files":[\n${JSON.stringify({ path: 'test/c.test.ts', reason: 'green-slow', seconds: 31, result: 'green', ...fields })}\n]}`);
    };
    afterAll(() => writeFileSync(manifest, original));

    test('passes the anchor once and the cases the entry declares, with or without the suite path bun prints', () => {
      writeManifest({ cases: 5, anchor });
      for (const suite of [undefined, 'the agent fill reads the graph through the madarch CLI']) {
        const result = runReport(report([...others, anchor], suite), '--slow');
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(`(pass) ${suite === undefined ? '' : `${suite} > `}${anchor} [12.34ms]`);
        expect(result.stderr).not.toContain('::error');
      }
    });

    test('fails when the anchor line is not in the output, and when it appears twice', () => {
      writeManifest({ cases: 5, anchor });
      const missing = runReport(report(others), '--slow');
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain(`::error file=test/c.test.ts,line=1::test/c.test.ts ran the anchor case ${JSON.stringify(anchor)} 0 times as a pass`);
      const twice = runReport(report([anchor, ...others, anchor]), '--slow');
      expect(twice.status).toBe(1);
      expect(twice.stderr).toContain(`ran the anchor case ${JSON.stringify(anchor)} 2 times as a pass`);
    });

    test('fails when fewer cases pass than the entry declares', () => {
      writeManifest({ cases: 5, anchor });
      const result = runReport(report([...others.slice(0, 3), anchor]), '--slow');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('::error file=test/c.test.ts,line=1::test/c.test.ts ran 4 passing cases; the slow list declares 5');
      expect(result.stderr).not.toContain('the anchor case');
    });

    test('an entry without an anchor is answered exactly as before', () => {
      writeManifest({});
      const result = runReport('', '--slow');
      expect(result.status).toBe(0);
      expect(result.stderr).not.toContain('::error');
      expect(result.called).toEqual(['test', './test/c.test.ts', '--timeout=60000']);
    });

    test('refuses an anchor that names no case, and one without the cases it is checked against', () => {
      for (const [fields, message] of [
        [{ anchor }, 'test/c.test.ts names an anchor case but no cases; the anchor is checked against the number of cases the entry declares'],
        [{ cases: 2, anchor: '' }, 'test/c.test.ts names no anchor case; an anchor names the one case its file must always run'],
        [{ cases: 2, anchor: 7 }, 'test/c.test.ts names no anchor case; an anchor names the one case its file must always run'],
      ] as const) {
        writeManifest(fields);
        const result = run('--slow');
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(`${manifest}:2: ${message}`);
        expect(result.called).toEqual([]);
      }
    });
  });

  test('refuses unreadable or malformed manifests with an absolute source location', () => {
    const manifest = join(fixture, 'test', 'slow-files.json');
    const original = readFileSync(manifest, 'utf8');
    try {
      for (const source of ['{', 'null', '3', '{}', '{"files":{}}']) {
        writeFileSync(manifest, source);
        const result = run();
        expect(result.status).toBe(2);
        expect(result.stderr).toContain(`${manifest}:1: `);
        expect(result.stderr).toContain(source === '{' ? 'cannot read the slow list:' : 'the slow list must be an object with a "files" array');
      }
    } finally {
      writeFileSync(manifest, original);
    }
  });

  test('runs only the slow list with --slow', () => {
    const result = run('--slow');
    expect(result.status).toBe(0);
    expect(result.called).toEqual(['test', './test/c.test.ts', '--timeout=60000']);
  });

  test('forwards --shard=i/n and the timing flags to bun', () => {
    const result = run('--shard=2/3', '--timings=/tmp/timings.json', '--update-timings');
    expect(result.status).toBe(0);
    expect(result.called).toContain('--shard=2/3');
    expect(result.called).toContain('--timings=/tmp/timings.json');
    expect(result.called).toContain('--update-timings');
    expect(result.called).toContain('./test/a.test.ts');
    expect(result.called).not.toContain('./test/c.test.ts');
  });

  test('adds the sixty-second hang guard when the caller names no timeout', () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.called.filter((argument) => argument.startsWith('--timeout'))).toEqual(['--timeout=60000']);
  });

  test('keeps a caller-supplied timeout and adds no guard', () => {
    for (const args of [['--timeout=1234'], ['--timeout', '2345']]) {
      const result = run(...args);
      expect(result.status).toBe(0);
      expect(result.called.filter((argument) => argument.startsWith('--timeout'))).toEqual(args.filter((argument) => argument.startsWith('--timeout')));
      expect(result.called.slice(-args.length)).toEqual(args);
    }
  });

  test('--only runs just the named file', () => {
    const result = run('--only', 'test/a.test.ts');
    expect(result.status).toBe(0);
    expect(result.called).toEqual(['test', './test/a.test.ts', '--timeout=60000']);
  });

  test('--only refuses a file the selected mode leaves out', () => {
    const result = run('--only', 'test/c.test.ts');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('test/c.test.ts');
  });

  test('--only without a value, or with one that is another flag, runs nothing', () => {
    for (const args of [['--only'], ['--only', '--slow']]) {
      const result = run(...args);
      expect(result.status).toBe(2);
      expect(result.stderr).toBe('run-tests: --only names one test file, and none was given\n');
      expect(result.called).toEqual([]);
    }
  });

  test('a value written apart from its flag keeps its place beside it', () => {
    const result = run('--test-name-pattern', 'a case', './test/b.test.ts');
    expect(result.status).toBe(0);
    const at = result.called.indexOf('--test-name-pattern');
    expect(result.called.slice(at, at + 3)).toEqual(['--test-name-pattern', 'a case', './test/b.test.ts']);
  });

  test('a short flag with its value written onto it reaches bun as one word', () => {
    const result = run('-t=Smoke');
    expect(result.status).toBe(0);
    expect(result.called).toContain('-t=Smoke');
    expect(result.called.filter((argument) => /^-[A-Za-z=]/.test(argument))).toEqual(['-t=Smoke']);
  });

  test('--only names its file however the value is written', () => {
    const result = run('--only=test/b.test.ts');
    expect(result.status).toBe(0);
    expect(result.called).toEqual(['test', './test/b.test.ts', '--timeout=60000']);
  });

  test('a value written onto a control flag is not that control', () => {
    for (const argument of ['--dry-run=false', '--slow=1']) {
      const result = run(argument);
      expect(result.status).toBe(0);
      expect(result.called).toContain(argument);
      expect(result.stdout).toBe('');
    }
  });

  test('a real Bun runs the one case a short filter names', () => {
    const file = join(fixture, 'test', 'smoke.test.ts');
    writeFileSync(file, "import { test } from 'bun:test';\ntest('Smoke case', () => {});\ntest('other case', () => { throw new Error('the filter did not narrow the run'); });\n");
    try {
      const result = realRun('--only', 'test/smoke.test.ts', '-t=Smoke');
      // Bun's reporter answers on the stream the runner handed it, which inside this run is the captured error stream.
      const output = `${result.stdout}${result.stderr}`;
      expect(result.status).toBe(0);
      expect(output).toContain('1 pass');
      expect(output).not.toContain('the filter did not narrow the run');
    } finally {
      rmSync(file, { force: true });
    }
  });

  test('a real Bun still runs a failing case when a control flag carries a value', () => {
    const file = join(fixture, 'test', 'red.test.ts');
    writeFileSync(file, "import { test, expect } from 'bun:test';\ntest('a case that fails', () => { expect(1).toBe(2); });\n");
    try {
      const result = realRun('--only', 'test/red.test.ts', '--dry-run=false');
      expect(result.status).toBe(1);
      expect(`${result.stdout}${result.stderr}`).toContain('a case that fails');
    } finally {
      rmSync(file, { force: true });
    }
  });

  test('--dry-run lists the selected files and runs none', () => {
    const result = run('--dry-run');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['test/a.test.ts', 'test/b.test.ts', 'test/nested/test/a.test.ts']);
    expect(result.called).toEqual([]);
  });

  test('a slow list naming a file that is not there is refused', () => {
    writeFileSync(join(fixture, 'test', 'slow-files.json'), JSON.stringify({
      version: 1,
      measuredOn: '2026-11-18',
      files: [{ path: 'test/gone.test.ts', seconds: 31, reason: 'green-slow' }],
    }));
    try {
      const result = run();
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('test/gone.test.ts');
    } finally {
      writeFileSync(join(fixture, 'test', 'slow-files.json'), JSON.stringify({
        version: 1,
        measuredOn: '2026-11-18',
        files: [{ path: 'test/c.test.ts', seconds: 31, reason: 'green-slow', result: 'green' }],
      }));
    }
  });
});

test('a missing Bun executable points at the runner, not the slow inventory', () => {
  const result = Bun.spawnSync([process.execPath, RUNNER], { cwd: fixture, env: { ...process.env, PATH: '/nonexistent' }, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toContain(`${RUNNER}:1: bun test did not start:`);
  expect(result.stderr.toString()).not.toContain('slow-files.json:1');
});
