import { z } from 'zod';
import type { CommandName } from '../fill/commands/port.js';
import { operation, readMeta } from './contract.js';

function unit(name: string, tool: CommandName, help: string, output: z.ZodType) {
  const command = `madarch fill unit ${name} --stdin --json < request.json`;
  return operation({
    id: `fill.unit.${name}`, command: ['fill', 'unit', name], method: 'POST',
    path: `/api/fill-runs/:run/units/:unit/${name}`, permission: 'submit', audiences: ['attempt'],
    help, example: command, stdin: true,
    tool, unitTool: tool, input: z.json(),
    output: z.strictObject({ data: output, _meta: readMeta, note: z.string().optional() }),
    errors: ['ATTEMPT_MISMATCH', 'TURN_CUT', 'TARGET_UNAVAILABLE', 'UNIT_FINALIZED', 'NOT_COMMITTED', 'EVIDENCE_INVALID', 'NOT_AUTHORIZED'],
    async run(context, body) { return await context.attempt!.commands!.execute(tool, body); },
  });
}

export const unitOperations = [
  unit('open-question', 'open_question', 'Open a question on a visible entity',
    z.strictObject({ status: z.enum(['opened', 'exists']), uid: z.string() })),
  unit('report-problem', 'report_problem', 'Report an unreadable source position',
    z.strictObject({ status: z.enum(['accepted', 'duplicate']) })),
];
