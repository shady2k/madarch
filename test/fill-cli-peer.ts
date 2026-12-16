/** Embedded in fixture ACP peers so their reads and writes use the real CLI. */
export const fillCliPeer = String.raw`
const submitFixtureFacts = async (result) => {
  const edges = [...(result.edges ?? [])];
  const vertices = (result.vertices ?? []).map(({ requiredRelations = [], ...row }) => {
    const self = { kind: row.kind, key: row.key, ...(row.keyEdges === undefined ? {} : { keyEdges: row.keyEdges }) };
    for (const { target, side, ...relation } of requiredRelations) {
      edges.push({ ...relation, from: side === 'from' ? self : target, to: side === 'to' ? self : target, evidence: relation.evidence ?? row.evidence });
    }
    return row;
  });
  const cited = async (fact) => {
    if (fact.evidence?.target !== undefined || fact.evidence?.path === undefined) return fact;
    const { path, lineStart, lineEnd } = fact.evidence;
    const read = await invoke('cat', [path + ':' + lineStart + '-' + lineEnd]);
    const base = read.data?.data?.files?.[0]?.evidenceBase;
    return base === undefined ? fact : { ...fact, evidence: { ...base, lineStart, lineEnd } };
  };
  return await invoke('submit', { ...result, vertices: await Promise.all(vertices.map(cited)), edges: await Promise.all(edges.map(cited)) });
};

const writeCommands = {
  open_question: 'open-question', report_problem: 'report-problem',
};
const readCommands = ['ls', 'cat', 'grep', 'show'];
const runCli = async (words, args) => {
  const child = Bun.spawn(['madarch', ...words], {
    stdin: args === undefined ? 'ignore' : new Blob([typeof args === 'string' ? args : JSON.stringify(args)]), stdout: 'pipe', stderr: 'pipe',
  });
  const [text, diagnostic, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { text, diagnostic, code };
};
const invoke = async (name, args) => {
  const reply = name === 'submit' ? await runCli(['submit', '--stdin'], args) : Object.hasOwn(writeCommands, name)
    ? await runCli(['fill', 'unit', writeCommands[name], '--json', '--stdin'], args)
    : await runCli([name, '--json', '--', ...args]);
  if (reply.text.trim() === '') throw new Error(reply.diagnostic || ('madarch exited with code ' + reply.code));
  return { text: reply.text, data: JSON.parse(reply.text), failed: reply.code !== 0 };
};
const advertisedCommands = async () => {
  const response = await fetch(process.env.MADARCH_API_URL + '/api/openapi.json', {
    headers: { authorization: 'Bearer ' + process.env.MADARCH_RUN_TOKEN },
  });
  const paths = (await response.json()).paths;
  return [
    ...(paths['/api/attempt/submit'] === undefined ? [] : ['submit']),
    ...readCommands.filter(name => paths['/api/attempt/source/' + name]),
    ...Object.keys(writeCommands).filter(tool => Object.keys(paths).some(path => path.endsWith('/' + writeCommands[tool]))),
  ];
};
const unnumber = (text) => text?.replace(/^==> .* <==\n/gm, '').replace(/^\d+: /gm, '');
`;
