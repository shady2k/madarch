import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  architectureCheck, architectureCheckPasses, architectureProblemLines,
} from '../scripts/check/architecture/check.js';

const judge = `import { verdictsClient, verdictsProfile } from '../mcp/registry.js';
const profile = verdictsProfile(ports);
const client = verdictsClient(profile, finished, refused);`;

const callHandler = `import { CallToolRequestSchema as Call } from '@modelcontextprotocol/sdk/types.js';
function createServer(profile, options) {
  let pending = Promise.resolve();
  server.setRequestHandler(Call, (request, { requestId }) => {
    const answer = pending.then(async () => {
      const { name, arguments: args } = request.params;
      try {
        const dispatch = () => profile.call(name, args, JSON.stringify(requestId));
        const result = await (options.aroundCall === undefined ? dispatch() : options.aroundCall(dispatch, name, args));
        return toolReply(result);
      } catch (error) { return { content: [], isError: true }; }
    });
    return answer;
  });
}
function toolReply(result) { return { content: result.answer, isError: result.isError }; }`;

const cases = [
  {
    name: 'a second inline list in the fill wrapper',
    file: 'src/fill/agent-graph.ts',
    source: "export const tools = [{ name: 'shadow', description: 'A second tool', inputSchema: { type: 'object' } }];",
    line: 1,
    problem: 'inputSchema',
  },
  {
    name: 'a judge-local verdict definition with a computed key',
    file: 'src/knowledge/graph-verdict-acp-judge.ts',
    source: "export const verdict = { name: 'verdicts', description: 'Verdict', ['inputSchema']: { type: 'object' } };",
    line: 1,
    problem: 'inputSchema',
  },
  {
    name: 'a second SDK registration moved under the MCP folder',
    file: 'src/mcp/alternate.ts',
    source: `// A real second tool registration.
import { McpServer as Alternate } from '@modelcontextprotocol/sdk/server/mcp.js';
const extra = new Alternate(info);
extra.registerTool('shadow', config, handle);`,
    line: 2,
    problem: '@modelcontextprotocol/sdk/server/mcp.js',
  },
  {
    name: 'a list supplied to the real SDK handler without declaring new tools',
    file: 'src/mcp/server.ts',
    source: "import { ListToolsRequestSchema as List } from '@modelcontextprotocol/sdk/types.js';\nserver.setRequestHandler(List, () => ({ tools: [] }));",
    line: 2,
    problem: 'tools/list',
  },
  {
    name: 'the SDK call handler bypasses the profile dispatch',
    file: 'src/mcp/server.ts',
    source: callHandler.replace('await (options.aroundCall === undefined ? dispatch() : options.aroundCall(dispatch, name, args))', 'await localDispatch()'),
    line: 4,
    problem: 'tools/call',
  },
  {
    name: 'the SDK handler returns a local reply after calling the registry',
    file: 'src/mcp/server.ts',
    source: callHandler.replace('return toolReply(result);', 'return toolReply(localResult);'),
    line: 4,
    problem: 'tools/call',
  },
  {
    name: 'separate instructions in the SDK adapter',
    file: 'src/mcp/server.ts',
    source: "import { Server } from '@modelcontextprotocol/sdk/server/index.js';\nnew Server(info, { instructions: 'Different tools' });",
    line: 2,
    problem: 'initialize instructions',
  },
  {
    name: 'instructions generated from a separate list in the registry',
    file: 'src/mcp/registry.ts',
    source: "import { instructionsOf } from './registry/instructions.js';\nconst profile = { definitions, instructions: instructionsOf(name, []) };",
    line: 2,
    problem: 'profile instructions',
  },
  {
    name: 'fill HTTP receives a rebuild of an existing profile',
    file: 'src/fill/agent-graph.ts',
    source: "import { startMcpHttp as start } from '../mcp/server.js';\nstart({ ...profile, definitions: other }, options);",
    line: 2,
    problem: 'transport profile',
  },
  {
    name: 'product stdio receives a profile from a local factory',
    file: 'src/mcp/authored.ts',
    source: "import { serveMcpStdio } from './server.js';\nconst profile = localFactory();\nserveMcpStdio(profile, options);",
    line: 3,
    problem: 'transport profile',
  },
  {
    name: 'a second SDK server actually registers a list handler in the shared adapter',
    file: 'src/mcp/server.ts',
    source: `import { Server as SDK } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema as List } from '@modelcontextprotocol/sdk/types.js';
function createServer(profile) {
  const server = new SDK(info, { instructions: profile.instructions });
  server.setRequestHandler(List, () => ({ tools: [...profile.definitions] }));
  const second = new SDK(info, { instructions: profile.instructions });
  second.setRequestHandler(List, () => ({ tools: [...profile.definitions] }));
}`,
    line: 6,
    problem: 'second SDK server',
  },
  {
    name: 'a limited fill profile is advertised using the full profile name',
    file: 'src/mcp/registry/instructions.ts',
    source: `const availableNames = { fill: ['graph_query', 'submit_result'] };
export function instructionsOf(profile, tools) {
  const names = availableNames[profile];
  return \`\${PROFILE_LEADS[profile]}\n\nTools: \${names.join(', ')}.\`;
}`,
    line: 4,
    problem: 'effective tool instructions',
  },
  {
    name: 'a judge receives unchecked tools from a request factory',
    file: 'src/knowledge/graph-verdict-acp-judge.ts',
    source: `${judge}
agent.run(buildRequest(client));`,
    line: 4,
    problem: 'judge tool client',
  },
  {
    name: 'a judge assembled with a different list of existing tools',
    file: 'src/knowledge/graph-verdict-acp-judge.ts',
    source: 'agent.run({ id, prompt, tools: { definitions: existing, call, finished } });',
    line: 1,
    problem: 'judge tool client',
  },
];

async function checkFixture(file: string, source: string) {
  const root = mkdtempSync(join(tmpdir(), 'madarch-architecture-mcp-'));
  try {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
    mkdirSync(join(root, '.architecture'));
    writeFileSync(join(root, '.architecture', 'violations.json'), '[]\n');
    const report = await architectureCheck({ root, rules: ['one-mcp-registry'] });
    return { report, target };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test.each(cases)('$name fails the MCP architecture check', async ({ file, source, problem, line }) => {
  const { report, target } = await checkFixture(file, source);
  expect(architectureCheckPasses(report)).toBe(false);
  expect(report.found).toEqual([{ rule: 'one-mcp-registry', file, symbol: problem, line }]);
  expect(architectureProblemLines(report)[0]).toContain(`${target}:${line}:`);
});

test('judge requests may put unrelated fields in a separate object', async () => {
  const { report } = await checkFixture('src/knowledge/graph-verdict-acp-judge.ts', `${judge}
const fields = { id, prompt };
const request = { ...fields, tools: client };
agent.run(request);`);
  expect(architectureProblemLines(report)).toEqual([]);
});

test('the registered SDK handler returns the wired registry answer', async () => {
  const { report } = await checkFixture('src/mcp/server.ts', callHandler);
  expect(architectureProblemLines(report)).toEqual([]);
});
