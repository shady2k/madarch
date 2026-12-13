/** Embedded in fixture ACP peers so their reads and writes use the real CLI. */
export const fillCliPeer = String.raw`
import { appendFileSync as appendFixtureFact } from 'node:fs';
const submitFixtureFacts = async (result) => {
  for (const fact of [...(result.vertices ?? []), ...(result.edges ?? [])]) {
    const { evidence, ...fields } = fact;
    if (evidence?.path === undefined) {
      appendFixtureFact('out/facts.jsonl', JSON.stringify(fact) + '\n');
      continue;
    }
    const { path, lineStart, lineEnd } = evidence;
    const read = await invoke('cat', [path + ':' + lineStart + '-' + lineEnd]);
    const quote = unnumber(read.data?.data?.text)?.replace(/\n$/u, '');
    appendFixtureFact('out/facts.jsonl', JSON.stringify({ ...fields, evidence: { path, lineStart, lineEnd, quote } }) + '\n');
  }
};

const writeCommands = {
  open_question: 'open-question', report_problem: 'report-problem',
};
const readCommands = ['ls', 'cat', 'grep', 'show'];
const runCli = async (words, args) => {
  const child = Bun.spawn(['madarch', ...words], {
    stdin: args === undefined ? 'ignore' : new Blob([JSON.stringify(args)]), stdout: 'pipe', stderr: 'pipe',
  });
  const [text, diagnostic, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { text, diagnostic, code };
};
const invoke = async (name, args) => {
  const reply = Object.hasOwn(writeCommands, name)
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
    ...readCommands.filter(name => paths['/api/attempt/source/' + name]),
    ...Object.keys(writeCommands).filter(tool => Object.keys(paths).some(path => path.endsWith('/' + writeCommands[tool]))),
  ];
};
const unnumber = (text) => text?.replace(/^==> .* <==\n/gm, '').replace(/^\d+: /gm, '');
`;
