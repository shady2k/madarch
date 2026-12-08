#!/usr/bin/env bun
/**
 * The `madarch` command line: `bun scripts/madarch.ts new [--home <folder>]`,
 * reached as `madarch` after `bun link` in a checkout (the `bin` field in
 * `package.json`) and as the compiled release binary the release build makes
 * (`bun build --compile` on this file; scripts/build-binary.ts assembles it).
 * The parsing, the printing and the exit codes live in `src/product/cli.ts`;
 * this script is only the entry: 0 when the work is done, 2 when an argument
 * or the products home cannot be used, 1 when a step failed (git refused),
 * each naming what is wrong on standard error.
 *
 * The command graph is loaded with a dynamic import below, after this
 * file's own statements run. Inside a compiled binary that order is what
 * keeps one pinned import of the product-repository program quiet: the
 * pinned release carries a guard that runs its own command line when a
 * running program's entry point resolves to the pinned file itself, and Bun
 * hands a compiled binary's entry position to every bundled module alike —
 * without the shift the pinned program would answer the user's arguments
 * (and refuse them) before madarch sighted a single one. Pointing
 * `process.argv[1]` at the running executable first breaks that match; a
 * source checkout never matched it anyway, so the source runs keep their
 * argv as `bun scripts/madarch.ts …` laid it.
 */
import { roleWordOf } from '../src/product/role-word.js';

process.argv[1] = process.execPath;

// The plugin host runs a plugin on the Bun inside this binary (decision 0035, item 7): a compiled binary has no
// separate interpreter to start, so it starts itself with the entry as its first word and runs that module, and the
// sandbox gives it no other way in. The word is internal and stands only first: it is not a flag of the command line,
// so `madarch --help --plugin-entry` is the help the command line answers.
if (process.argv[2] === '--plugin-entry') {
  delete process.env.MADARCH_STARTUP_CONTEXT;
  const entry = process.argv[3];
  if (entry === undefined) {
    console.error('madarch: --plugin-entry names the module to run, and none was given');
    process.exit(2);
  }
  await import(entry);
} else {
  const { startupEntry, startupBegin } = await import('../src/obs/log.js');
  // The role this start-up is labelled with is the dispatcher's own word, read by the one reader both use.
  const roleWord = roleWordOf(process.argv.slice(2));
  const role = roleWord === undefined ? (process.argv[2] === 'daemon-serve' ? 'daemon' : 'cli') : roleWord.role === 'fill' ? 'fill' : 'api';
  startupEntry(role);
  const commandPhase = process.argv[2] === 'stop' ? 'command.stop' : process.argv[2] === 'serve' ? 'command.serve' : 'command.other';
  const terminal = startupBegin(role === 'cli' ? commandPhase : `role.${role}`);
  process.once('exit', (code) => terminal(code === 0 ? 'ok' : 'error'));
  const { main } = await import('../src/product/cli.js');
  process.exitCode = await main(process.argv.slice(2));
}
