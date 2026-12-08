import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  architectureCheck, architectureCheckPasses, architectureProblemLines,
} from '../scripts/check/architecture/check.js';

const cases = [
  {
    name: 'a second inline list in the fill wrapper',
    file: 'src/fill/agent-graph.ts',
    source: "export const tools = [{ name: 'shadow', description: 'A second tool', inputSchema: { type: 'object' } }];",
    problem: 'inputSchema',
  },
  {
    name: 'a judge-local verdict definition with a computed key',
    file: 'src/knowledge/graph-verdict-acp-judge.ts',
    source: "export const verdict = { name: 'verdicts', description: 'Verdict', ['inputSchema']: { type: 'object' } };",
    problem: 'inputSchema',
  },
  {
    name: 'a second SDK registration moved under the MCP folder',
    file: 'src/mcp/alternate.ts',
    source: "import { McpServer as Alternate } from '@modelcontextprotocol/sdk/server/mcp.js';",
    problem: '@modelcontextprotocol/sdk/server/mcp.js',
  },
  {
    name: 'a list supplied to the real SDK handler without declaring new tools',
    file: 'src/mcp/server.ts',
    source: "import { ListToolsRequestSchema as List } from '@modelcontextprotocol/sdk/types.js';\nserver.setRequestHandler(List, () => ({ tools: [] }));",
    problem: 'tools/list',
  },
  {
    name: 'the SDK call handler bypasses the profile dispatch',
    file: 'src/mcp/server.ts',
    source: "import { CallToolRequestSchema as Call } from '@modelcontextprotocol/sdk/types.js';\nserver.setRequestHandler(Call, () => localDispatch());",
    problem: 'tools/call',
  },
  {
    name: 'separate instructions in the SDK adapter',
    file: 'src/mcp/server.ts',
    source: "import { Server } from '@modelcontextprotocol/sdk/server/index.js';\nnew Server(info, { instructions: 'Different tools' });",
    problem: 'initialize instructions',
  },
  {
    name: 'instructions generated from a separate list in the registry',
    file: 'src/mcp/registry.ts',
    source: "import { instructionsOf } from './registry/instructions.js';\nconst profile = { definitions, instructions: instructionsOf(name, []) };",
    problem: 'profile instructions',
  },
  {
    name: 'fill HTTP receives a rebuild of an existing profile',
    file: 'src/fill/agent-graph.ts',
    source: "import { startMcpHttp as start } from '../mcp/server.js';\nstart({ ...profile, definitions: other }, options);",
    problem: 'transport profile',
  },
  {
    name: 'product stdio receives a profile from a local factory',
    file: 'src/mcp/authored.ts',
    source: "import { serveMcpStdio } from './server.js';\nconst profile = localFactory();\nserveMcpStdio(profile, options);",
    problem: 'transport profile',
  },
  {
    name: 'a judge assembled with a different list of existing tools',
    file: 'src/knowledge/graph-verdict-acp-judge.ts',
    source: 'agent.run({ id, prompt, tools: { definitions: existing, call, finished } });',
    problem: 'judge tool client',
  },
];

test.each(cases)('$name fails the MCP architecture check', async ({ file, source, problem }) => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-architecture-mcp-'));
  try {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
    mkdirSync(join(root, '.architecture'));
    writeFileSync(join(root, '.architecture', 'violations.json'), '[]\n');
    const report = await architectureCheck({ root, rules: ['one-mcp-registry'] });
    expect(architectureCheckPasses(report)).toBe(false);
    expect(report.found).toHaveLength(1);
    expect(report.found[0]).toMatchObject({ rule: 'one-mcp-registry', file, symbol: problem });
    expect(architectureProblemLines(report)[0]).toContain(`${target}:${report.found[0]!.line}:`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
