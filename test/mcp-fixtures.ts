/** A scripted ACP peer's MCP client, embedded in the fixture's subprocess. */
export const mcpHttpPeer = `
const mcpSessions = new Map();
const mcpPost = async (server, message) => {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...Object.fromEntries((server.headers ?? []).map(({ name, value }) => [name, value])),
  };
  const post = async (body, sessionId) => {
    const response = await fetch(server.url, {
      method: 'POST', headers: { ...headers, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('the MCP server answered HTTP ' + response.status + ': ' + await response.text());
    return response;
  };
  const initialize = async (request) => {
    const response = await post(request);
    const sessionId = response.headers.get('mcp-session-id');
    if (!sessionId) throw new Error('the MCP server did not open a session');
    const reply = await response.json();
    return { sessionId, reply };
  };
  if (message.method === 'initialize') {
    const session = initialize(message);
    mcpSessions.set(server.url, session);
    return (await session).reply;
  }
  let session = mcpSessions.get(server.url);
  if (!session) {
    session = (async () => {
      const initialized = await initialize({ jsonrpc: '2.0', id: 'fixture-init', method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'acp-fixture', version: '1' } } });
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, initialized.sessionId);
      return initialized;
    })();
    mcpSessions.set(server.url, session);
  }
  const response = await post(message, (await session).sessionId);
  return response.status === 202 ? null : await response.json();
};
`;

/** Model a client which waits for each reply before preparing its next request. */
export function serialMcpFixture(requests: AsyncIterable<string>, write: (line: string) => void) {
  let expected: string | number | undefined;
  let resolve: (() => void) | undefined;
  return {
    input: (async function* () {
      for await (const request of requests) {
        expected = JSON.parse(request).id;
        const received = expected === undefined ? undefined : new Promise<void>(done => { resolve = done; });
        yield request;
        if (received !== undefined) await received;
      }
    })(),
    output: { write(line: string) {
      write(line);
      if (JSON.parse(line).id === expected) resolve?.();
    } },
  };
}
