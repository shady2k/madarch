import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { operationError } from '../src/operations/contract.js';
import { operations } from '../src/operations/registry.js';
import { PluginProtocolMessage } from '../src/plugin/protocol.js';
import { pluginOperationFrame } from '../src/plugin/stdio-operations.js';

/** Publish the application projections alongside the lifecycle message schemas. */
export function renderPluginProtocol() {
  const lifecycle = PluginProtocolMessage;
  const anyOf: unknown[] = [...lifecycle.anyOf];
  const append = (shape: z.ZodType) => {
    const schema = z.toJSONSchema(shape, { io: 'input' });
    const base = `#/anyOf/${anyOf.length}`;
    anyOf.push(JSON.parse(JSON.stringify(schema, (key, value) =>
      key === '$ref' && typeof value === 'string' && value.startsWith('#') ? base + value.slice(1) : value)));
  };
  for (const entry of operations.filter(entry => entry.stdio !== undefined)) {
    append(pluginOperationFrame.extend({ method: z.literal(entry.id), params: pluginOperationFrame.shape.params.extend({ input: entry.input }) }));
  }
  append(z.strictObject({
    jsonrpc: z.literal('2.0'), id: pluginOperationFrame.shape.id,
    error: z.strictObject({ code: z.literal(-32000), message: z.string(), data: operationError }),
  }));
  return { ...lifecycle, anyOf };
}

if (import.meta.main) {
  const file = fileURLToPath(new URL('../schema/plugin-protocol.schema.json', import.meta.url));
  writeFileSync(file, `${JSON.stringify(renderPluginProtocol(), null, 2)}\n`);
}
