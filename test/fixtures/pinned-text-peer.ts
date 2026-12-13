import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

// The test prepends its one loopback rendezvous URL when compiling this ACP adapter.
declare const gateAddress: string;

const reply = (id: unknown, result: unknown) => {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
};

createInterface({ input: process.stdin }).on('line', async line => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') {
    reply(request.id, { protocolVersion: 1, agentCapabilities: {} });
  } else if (request.method === 'session/new') {
    reply(request.id, { sessionId: 'pinned-text-gate' });
  } else if (request.method === 'session/prompt') {
    const commands = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      async fetch(message) {
        if (message.method !== 'POST' || new URL(message.url).pathname !== new URL(gateAddress).pathname) {
          return new Response(null, { status: 404 });
        }
        const { args, body } = await message.json() as { args: string[]; body?: unknown };
        try {
          const cli = Bun.spawn(['madarch', ...args], {
            stdin: body === undefined ? 'ignore' : new Blob([JSON.stringify(body)]),
            stdout: 'pipe', stderr: 'pipe',
          });
          const [code, stdout, stderr] = await Promise.all([
            cli.exited, new Response(cli.stdout).text(), new Response(cli.stderr).text(),
          ]);
          return Response.json({ code, stdout, stderr });
        } catch (error) {
          return Response.json({ code: 127, stdout: '', stderr: String(error) });
        }
      },
    });
    try {
      const result = await fetch(gateAddress, {
        method: 'POST',
        body: JSON.stringify({
          port: commands.port,
          url: process.env.MADARCH_API_URL,
          token: process.env.MADARCH_RUN_TOKEN,
          run: process.env.MADARCH_RUN_ID,
          unit: process.env.MADARCH_UNIT_ID,
        }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!result.ok) throw new Error(await result.text());
      const facts = await result.json() as readonly object[];
      for (const fact of facts) appendFileSync('out/facts.jsonl', JSON.stringify(fact) + '\n');
      reply(request.id, { stopReason: 'end_turn', usage: { inputTokens: 300, outputTokens: 150, totalTokens: 450 } });
    } catch (error) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: String(error) } }) + '\n');
    } finally {
      await commands.stop(true);
    }
  }
});
