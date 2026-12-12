import { z } from 'zod';
import type { CommandName } from '../fill/commands/port.js';
import { attemptEvidenceExample } from '../fill/commands/types.js';
import { batchItem, operation, readMeta } from './contract.js';

const batch = z.strictObject({ receipt: z.string().optional(), items: z.array(batchItem).min(1).max(20) });
const marker = z.enum(['complete', 'partial', 'inapplicable']);

function unit(name: string, tool: CommandName, help: string, output: z.ZodType) {
  const command = `madarch fill unit ${name} --stdin --json < request.json`;
  const example = tool === 'put_entities' || tool === 'put_relations' ? `${command}\n\n${attemptEvidenceExample}` : command;
  return operation({
    id: `fill.unit.${name}`, command: ['fill', 'unit', name], method: 'POST',
    path: `/api/fill-runs/:run/units/:unit/${name}`, permission: 'submit', audiences: ['attempt'],
    help, example, stdin: true,
    tool, unitTool: tool, input: z.json(),
    output: z.strictObject({ data: output, _meta: readMeta, note: z.string().optional() }),
    errors: ['ATTEMPT_MISMATCH', 'TURN_CUT', 'TARGET_UNAVAILABLE', 'UNIT_FINALIZED', 'NOT_COMMITTED', 'EVIDENCE_INVALID', 'NOT_AUTHORIZED'],
    async run(context, body) { return await context.attempt!.commands!.execute(tool, body); },
  });
}

export const unitOperations = [
  unit('put-entities', 'put_entities', 'Publish up to 20 entities with immutable citations', batch),
  unit('put-relations', 'put_relations', 'Publish up to 20 relations with immutable citations', batch),
  unit('retract-facts', 'retract_facts', 'Hold withdrawals of this producer’s retained facts',
    batch),
  unit('open-question', 'open_question', 'Open a question on a visible entity',
    z.strictObject({ status: z.enum(['opened', 'exists']), uid: z.string() })),
  unit('report-problem', 'report_problem', 'Report an unreadable source position',
    z.strictObject({ status: z.enum(['accepted', 'duplicate']) })),
  unit('finish', 'finish_fill', 'Record how the current unit ended',
    z.strictObject({
      requestedStatus: marker, effectiveStatus: marker, cause: z.string().optional(), acceptedCount: z.int(), rejectedCount: z.int(),
      retractions: z.strictObject({ applied: z.int(), dropped: z.int() }), receipt: z.string().optional(),
    })),
];
