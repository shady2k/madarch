/** Embedded in fixture ACP peers so their reads and writes go through the same CLI as a fill agent's shell calls. */
export const fillCliPeer = String.raw`
const graphCommands = {
  graph_overview: 'schema', search_entities: 'search', get_entities: 'show', read_text: 'text',
};
const writeCommands = {
  put_entities: 'put-entities', put_relations: 'put-relations', retract_facts: 'retract-facts',
  open_question: 'open-question', report_problem: 'report-problem', finish_fill: 'finish',
};
const runCommand = async (group, command, args) => {
  const child = Bun.spawn(['madarch', ...[group, group === 'fill' ? 'unit' : '', command].filter(Boolean), '--json', ...(group === 'describe' ? [] : ['--stdin'])], {
    stdin: new Blob([JSON.stringify(args)]), stdout: 'pipe', stderr: 'pipe',
  });
  const [text, diagnostic, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  if (text.trim() === '') throw new Error(diagnostic || ('madarch exited with code ' + code));
  return { text, data: JSON.parse(text), failed: code !== 0 };
};
const invoke = async (name, args) => await runCommand(
  Object.hasOwn(writeCommands, name) ? 'fill' : 'graph',
  writeCommands[name] ?? graphCommands[name] ?? name, args,
);
const advertisedCommands = async () => {
  const description = await runCommand('describe', '', {});
  return description.data.data.flatMap(entry => entry.command[1] === 'unit'
    ? Object.keys(writeCommands).filter(tool => writeCommands[tool] === entry.command[2])
    : Object.keys(graphCommands).filter(tool => graphCommands[tool] === entry.command[1]));
};
`;
