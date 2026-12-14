import { describe, expect, spyOn, test } from 'bun:test';
import { main } from '../src/product/cli.js';

async function runMainCommand(args: readonly string[]) {
  const stdout = spyOn(console, 'log').mockImplementation(() => {});
  const stderr = spyOn(console, 'error').mockImplementation(() => {});
  let writtenOut = '';
  let writtenErr = '';
  const writeOut = spyOn(process.stdout, 'write').mockImplementation(value => { writtenOut += String(value); return true; });
  const writeErr = spyOn(process.stderr, 'write').mockImplementation(value => { writtenErr += String(value); return true; });
  try {
    const status = await main(args);
    const output = (calls: unknown[][]) => calls.map(words => words.join(' ') + '\n').join('');
    return { status, stdout: output(stdout.mock.calls) + writtenOut, stderr: output(stderr.mock.calls) + writtenErr };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    writeOut.mockRestore();
    writeErr.mockRestore();
  }
}

describe('product command argument parity', () => {
  const cases = [
    ['start', '', ['--home'], '--home needs a value: --home <value>, --port <value>, --host <value>, --no-open'],
    ['stop', '', ['--home'], '--home needs a value: --home <value>'],
    ['status', '', ['--home'], '--home needs a value: --home <value>'],
    ['daemon-serve', '', ['--home'], '--home needs a value: --home <value>, --port <value>, --host <value>'],
    ['trace', '', ['--store'], '--store needs a value: --home <value>, --run <value>, --store <value>'],
    ['init', ' [folder]', ['--home', '--no-open'], '--home needs a value, not "--no-open": --home <value>, --port <value>, --no-open, --template <value>'],
    ['list', '', ['--home='], '--home needs a value, not "": --home <value>'],
    ['rename', ' <name>', [], 'the name is missing: this subcommand takes name'],
    ['remote', ' <url>', [], 'the url is missing: this subcommand takes url'],
    ['repo', ' add <name> <url> [--source <path>] [--mode <link|move|clone>] [--branch <name>] [--product <folder>]', ['add', 'sample'], 'the url is missing: this subcommand takes verb name url'],
    ['catalogue', ' update', [], 'the verb is missing: this subcommand takes verb'],
    ['bootstrap', '', ['--product'], '--product needs a value: --product <value>'],
    ['clone', ' <url>', [], 'the url is missing: this subcommand takes url'],
    ['version', '', ['--json'], 'unknown option "--json" for version: machine-readable output is not supported by this command'],
    ['upgrade', '', ['--yes=true'], 'the --yes flag takes no value: it answers the prompt the command would ask'],
    ['reset', ' <product>', [], 'the product is missing: this subcommand takes product'],
  ] as const;

  test.each(cases)('%s preserves its usage and refusal', async (name, usage, args, reason) => {
    const help = await runMainCommand(name === 'repo' ? [name, 'add', '--help'] : [name, '--help']);
    expect(help.status).toBe(0);
    expect(help.stderr).toBe('');
    expect(help.stdout.split('\n')[0]).toBe(`usage: madarch ${name}${usage}`);
    const refused = await runMainCommand([name, ...args]);
    expect(refused.status).toBe(2);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toBe(`${reason}\n${reason.startsWith('command line:') ? '' : 'run madarch --help for help\n'}`);
  });
});

test('fill preserves usage and refuses a missing token-cap value on the start subcommand', async () => {
  const help = await runMainCommand(['fill', '--help']);
  expect(help.status).toBe(0);
  expect(help.stderr).toBe('');
  expect(help.stdout).toContain('Usage: madarch fill [options] [command]');
  expect(help.stdout).toContain('start [options]');

  const startHelp = await runMainCommand(['fill', 'start', '--help']);
  expect(startHelp.status).toBe(0);
  expect(startHelp.stderr).toBe('');
  expect(startHelp.stdout).toContain('Usage: madarch fill start [options]');
  expect(startHelp.stdout).toContain('--token-cap <value>');

  const refused = await runMainCommand(['fill', 'start', '--token-cap']);
  expect(refused.status).toBe(2);
  expect(refused.stdout).toBe('');
  expect(refused.stderr).toContain("option '--token-cap <value>' argument missing");
});

test('product CLI reports the first invalid word in input order', async () => {
  for (const [args, reason] of [
    [['list', '-x', '--home'], 'unexpected argument "-x": this subcommand takes no words'],
    [['list', '--', '--home'], 'unknown option "--": the options are --home <value>'],
    [['list', '--bogus', '--home='], 'unknown option "--bogus": the options are --home <value>'],
    [['list', '--home=/first', '--home=/second'], 'repeated option "--home=/second": home is given once'],
  ] as const) {
    const result = await runMainCommand(args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`${reason}\nrun madarch --help for help\n`);
  }
});
