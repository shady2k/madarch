import { describe, expect, spyOn, test } from 'bun:test';
import { main } from '../src/product/cli.js';

async function runMainCommand(args: readonly string[]) {
  const stdout = spyOn(console, 'log').mockImplementation(() => {});
  const stderr = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const status = await main(args);
    const output = (calls: unknown[][]) => calls.map(words => words.join(' ') + '\n').join('');
    return { status, stdout: output(stdout.mock.calls), stderr: output(stderr.mock.calls) };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

describe('product command argument parity', () => {
  const cases = [
    ['start', '', ['--home'], '--home needs a value: --home <value>, --port <value>, --host <value>'],
    ['stop', '', ['--home'], '--home needs a value: --home <value>'],
    ['status', '', ['--home'], '--home needs a value: --home <value>'],
    ['daemon-serve', '', ['--home'], '--home needs a value: --home <value>, --port <value>, --host <value>'],
    ['fill', ' [--product <folder>] [--home <folder>] [--entity <kind>]... [--vertex <entity id>] [--workers <n>] [--agent <id>] [--token-cap <n>] [--max-units <n>] [--retries <n>] [--json] [--probe-acp]', ['--token-cap'], 'command line:1: --token-cap must be a positive integer'],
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

test('product CLI reports the first invalid word in input order', async () => {
  for (const [args, reason] of [
    [['list', '-x', '--home'], 'unexpected argument "-x": this subcommand takes no words'],
    [['list', '--', '--home'], 'unknown option "--": the options are --home <value>'],
    [['list', '--bogus', '--home='], 'unknown option "--bogus": the options are --home <value>'],
    [['list', '--home=/first', '--home=/second'], 'repeated option "--home=/second": home is given once'],
    [['fill', '--workers', '--nope'], '--workers "--nope" is not a whole number from 1 through 64: the fill holds that many units in hand'],
  ] as const) {
    const result = await runMainCommand(args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`${reason}\nrun madarch --help for help\n`);
  }
});
