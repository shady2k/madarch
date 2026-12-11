import { Command, CommanderError } from 'commander';
import { withSpan } from '../obs/trace.js';

const fillNames = {
  'put-entities': 'put_entities',
  'put-relations': 'put_relations',
  'retract-facts': 'retract_facts',
  'open-question': 'open_question',
  'report-problem': 'report_problem',
  finish: 'finish_fill',
  describe: 'describe',
} as const;

function refusal(message: string): Error {
  return new Error(`${import.meta.path}:15: ${message}`);
}

async function callFillRun(name: string, body: string, argv: readonly string[]): Promise<number> {
  const token = process.env.MADARCH_RUN_TOKEN;
  const url = process.env.MADARCH_API_URL;
  if (!token || !url) throw refusal('A live fill requires MADARCH_RUN_TOKEN and MADARCH_API_URL.');
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.username || endpoint.password) {
    throw refusal('The fill endpoint must be HTTP on 127.0.0.1.');
  }
  const response = await withSpan('fill.command.request', { 'fill.command': name }, () => fetch(new URL(`/fill/${name}`, endpoint), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`, 'content-type': 'application/json',
      'x-madarch-argv': Buffer.from(JSON.stringify(argv), 'utf8').toString('base64url'),
    },
    redirect: 'error',
    body,
  }));
  process.stdout.write(`${await response.text()}\n`);
  if (!response.ok) {
    process.stderr.write(`${refusal(`The fill command ${name} was refused with HTTP ${response.status}. See the JSON response.`).message}\n`);
    return 1;
  }
  return 0;
}

function fillCommands(argv: readonly string[]): Command[] {
  return Object.entries(fillNames).map(([name, endpoint]) => new Command(name)
    .exitOverride()
    .configureOutput({ writeErr: message => process.stderr.write(`${refusal(message.trim()).message}\n`) })
    .description(endpoint === 'describe' ? 'Show the commands available in the current fill attempt' : 'Read a JSON request from standard input')
    .option('--json', 'Write JSON to standard output')
    .action(async () => {
      const body = endpoint === 'describe' ? '{}' : await Bun.stdin.text();
      const code = await callFillRun(endpoint, body, argv);
      if (code !== 0) throw new CommanderError(code, 'madarch.fill-run', '');
    }));
}

export function registerFillCommands(parent: Command, argv: readonly string[]): void {
  for (const command of fillCommands(argv)) parent.addCommand(command);
}

export function fillCommandNames(): string {
  return Object.keys(fillNames).join(', ');
}
