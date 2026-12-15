interface AgentFixtureObserver<Observation> {
  readonly url: string;
  observations(name: string): readonly Observation[];
  hold(): void;
  release(): void;
  close(): Promise<void>;
}

/** Lets a confined fixture report observations without granting it a host file path. */
export function startAgentFixtureObserver<Observation>(): AgentFixtureObserver<Observation> {
  const observations = new Map<string, Observation[]>();
  let released = false;
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, maxRequestBodySize: 1024 * 1024,
    async fetch(request) {
      const name = new URL(request.url).pathname.slice(1);
      if (request.method === 'GET' && name === 'release') return Response.json(released);
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const rows = observations.get(name) ?? [];
      rows.push(await request.json() as Observation);
      observations.set(name, rows);
      return Response.json({ count: rows.length });
    },
  });
  return {
    url: server.url.origin,
    observations: (name) => observations.get(name) ?? [],
    hold: () => { released = false; },
    release: () => { released = true; },
    async close() { await server.stop(true); },
  };
}

/** The executable a configured adapter finds in PATH, with no external script dependency. */
export function agentFixtureProgram(script: string): string {
  const interpreter = process.platform === 'linux' ? '/runtime/bun' : process.execPath;
  return `#!${interpreter}\n${script}`;
}
