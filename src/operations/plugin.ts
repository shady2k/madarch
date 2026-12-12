import { z } from 'zod';
import { PluginUnitRequest } from '../plugin/data-schemas.js';
import { sharedPluginSchema } from '../plugin/shared-schemas.js';
import { failure, operation, type CliValue } from './contract.js';

const folder = z.string().trim().min(1);
const unit = sharedPluginSchema(PluginUnitRequest);
const concurrency = z.int().min(1).max(64).default(1);
const argument = { name: 'dir', type: 'string', help: 'Folder holding the plugin manifest and sources', required: true } as const;
const options: readonly CliValue[] = [
  { name: 'repo', type: 'string', help: 'Repository to bind read-only' },
  { name: 'unit', path: ['units'], type: 'string', repeatJson: true, help: 'Unit as JSON (repeatable)' },
  { name: 'work', type: 'string', help: 'Keep the trace and logs in this folder' },
];
const local = { audiences: ['local'], permission: 'local' } as const;
const pluginCheckInput = z.strictObject({ dir: folder, repo: folder.optional(), work: folder.optional(), units: z.array(unit).default([]) });
const pluginRunInput = z.strictObject({
  dir: folder, repo: folder, work: folder.optional(), units: z.array(unit).min(1),
  plugins: concurrency, unitsPerPlugin: concurrency,
});

export interface PluginLocalOperations {
  check(input: z.output<typeof pluginCheckInput>): Promise<unknown>;
  run(input: z.output<typeof pluginRunInput>): Promise<unknown>;
}

const report = { work: z.string(), ok: z.boolean() };
const counters = z.strictObject({
  memoryPeakBytes: z.number(), oomKills: z.number(), pidsMaxHits: z.number(), cpuMicros: z.number(), pidsCurrent: z.number(),
});
const trace = {
  unitId: z.string(), bytes: z.number(), durationMs: z.number(), counters,
  stderr: z.strictObject({ file: z.string(), totalBytes: z.number(), truncated: z.boolean() }),
};
const cause = z.strictObject({ code: z.string(), message: z.string(), file: z.string().optional(), line: z.number().optional() });
const outcome = z.discriminatedUnion('state', [
  z.strictObject({ ...trace, state: z.literal('extracted'), result: z.json() }),
  z.strictObject({ ...trace, state: z.literal('not-extracted'), cause }),
]);

export const pluginCheck = operation({
  ...local, id: 'plugin.check', cli: { command: ['plugin', 'check'], argument, options },
  help: 'Check a plugin in the sandbox without publishing facts',
  example: 'madarch plugin check ./plugins/example --json',
  input: pluginCheckInput,
  output: z.strictObject({ ...report, lines: z.array(z.strictObject({ ok: z.boolean(), text: z.string() })) }),
  authorize: context => context.localPlugin !== undefined,
  async run({ localPlugin }, input) {
    return { isError: false, answer: await localPlugin!.check(input) };
  },
});

export const pluginRun = operation({
  ...local, id: 'plugin.run',
  cli: { command: ['plugin', 'run'], argument, options: [
    ...options,
    { name: 'plugins', type: 'integer', help: 'Maximum plugins running at once (1–64)' },
    { name: 'unitsPerPlugin', type: 'integer', help: 'Maximum active units per plugin (1–64)' },
  ] },
  help: 'Run declared plugin units under the production closure trust policy',
  example: `madarch plugin run ./plugins/example --repo . --unit '{"unitId":"u1","kind":"code.file","key":{"path":"schema.sql"}}'`,
  input: pluginRunInput,
  errors: ['PLUGIN_NEEDS_APPROVAL'],
  output: z.strictObject({
    ...report,
    plugins: z.array(z.strictObject({ pluginFolder: z.string(), closureHash: z.string(), units: z.array(outcome) })),
  }),
  authorize: context => context.localPlugin !== undefined,
  async run({ localPlugin }, input) {
    try {
      return { isError: false, answer: await localPlugin!.run(input) };
    } catch (error) {
      if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'needs-approval'
        && 'message' in error && typeof error.message === 'string') {
        return failure('PLUGIN_NEEDS_APPROVAL', `needs-approval: ${error.message}`);
      }
      throw error;
    }
  },
});
