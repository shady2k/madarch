/**
 * The machine's own way of opening an address in a browser (`machineOpener`,
 * which `madarch init` and `madarch start` ask after they print it).
 *
 * The serving itself is the products home's one server (`madarch start`,
 * `madarch stop`, `madarch status`: `src/product/daemon.ts` and
 * `src/server/http.ts`). A foreground `madarch serve` is gone (ALX-3153): one
 * wiki, one server, one address to write down.
 */
import { withSpanSync } from '../obs/trace.js';
import { spawn } from 'node:child_process';

/** The environment the opener's choice is read from, or the process's. */
export type ServeEnv = Readonly<Record<string, string | undefined>>;

/**
 * An address opener: the whole machine's way, or whatever a test holds
 * instead. It answers without waiting for the browser to close: a
 * foreground browser must never hold the server back, so the opener is
 * launched and its failure — a command that cannot run, or one that exits
 * with an error — is learned later, as a warning.
 */
export type Opener = (url: string) => Promise<{ ok: true } | { ok: false; message: string }>;

/** How the default opener resolves the browser it runs. */
function browserCommand(env: ServeEnv = process.env): string | { message: string } {
  const named = env.MADARCH_BROWSER?.trim() || env.BROWSER?.trim();
  if (named !== undefined && named !== '') return named;
  if (process.platform === 'linux') return 'xdg-open';
  if (process.platform === 'darwin') return 'open';
  return { message: `the platform ${process.platform} has no browser opener madarch knows` };
}

/** The machine's opener: a command pointer from the environment, or the platform's own. */
export function machineOpener(env: ServeEnv = process.env, options: { readonly privateAddress?: boolean } = {}): Opener {
  return (url) =>
    new Promise((resolveOutcome) => {
      const chosen = browserCommand(env);
      if (typeof chosen !== 'string') {
        resolveOutcome({ ok: false, message: chosen.message });
        return;
      }
      // A `BROWSER` in the wild often carries a `%s` where the address goes;
      // the plain form takes the address as the last argument.
      const argv = chosen.includes('%s') ? chosen.split('%s').map((part, index) => (index === 0 ? [part] : [url])).flat() : [chosen, url];
      let child;
      try {
        // Detached from this process's lifetime and never waited on here:
        // a foreground browser runs as long as it likes and the server
        // keeps serving. The exit and error handlers are attached at once,
        // so the child is reaped and cannot become a zombie.
        child = withSpanSync('process.run', { 'process.command': argv[0]!, 'process.args': options.privateAddress === true ? [] : argv.slice(1) }, () => spawn(argv[0]!, argv.slice(1), { stdio: 'ignore', detached: true }));
      } catch (error) {
        resolveOutcome({ ok: false, message: `the opener ${JSON.stringify(chosen)} could not be launched: ${(error as Error).message}` });
        return;
      }
      // The opener's lifetime is the browser's, never this process's: once
      // the handlers above are attached, the child is unref'd so a stopped
      // server does not stay alive while a browser (or a sleeping opener)
      // still runs (finding 8).
      child.unref();
      child.on('error', (error) => {
        resolveOutcome({ ok: false, message: `the opener ${JSON.stringify(chosen)} failed: ${error.message}` });
      });
      child.on('exit', (code, signal) => {
        if (code === 0) {
          resolveOutcome({ ok: true });
          return;
        }
        const said = signal !== null ? `killed by ${signal}` : `exit ${String(code)}`;
        resolveOutcome({ ok: false, message: `the opener ${JSON.stringify(chosen)} failed (${said})` });
      });
    });
}
