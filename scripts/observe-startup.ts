#!/usr/bin/env bun
/**
 * ALX-4493 diagnostic observer for the release smoke on macos-15-intel.
 *
 * Runs beside `scripts/build-binary.ts` in the same workflow step. It never
 * starts, kills, waits for, or reads the streams of the build, `init`, the
 * daemon or the API role: it only watches the process table from the moment
 * `init` appears under this step's `build-binary`, and prints allowlisted
 * facts (PIDs, PPIDs, start times, binary path, products folder, port, bounded
 * `sample` call frames, bounded `lsof` listener state and sanitized phase
 * records). Every mistake is reported as "no data", never as "process absent".
 * Its output is diagnostic only and must not change the smoke exit status.
 *
 *   bun scripts/observe-startup.ts --owner <step shell pid> [--snapshot-after-ms 90000]
 */
import { execFile } from 'node:child_process';
import { accessSync, constants, closeSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';

const PHASE_NAMES = new Set(['sandbox', 'databases', 'manifests', 'listener']);

interface Options {
  owner: number;
  snapshotAfterMs: number;
  pollMs: number;
}

interface ProcessRow {
  pid: number;
  ppid: number;
  lstart: string;
  command: string;
}

interface ToolResult {
  status: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  errorCode?: string;
}

interface InitIdentity {
  pid: number;
  ppid: number;
  lstart: string;
  binaryPath: string;
  products: string;
  port: number;
}

type Role = 'build-binary' | 'init' | 'daemon' | 'api' | 'other';

interface KnownProcess {
  pid: number;
  ppid: number;
  role: Role;
  lstart: string;
  binaryPath: string;
  firstSeenAt: number;
  lastSeenAt: number;
}

function log(message: string): void {
  console.error(`ALX-4493 observer: ${message}`);
}

function parseOptions(argv: readonly string[]): Options | undefined {
  let owner: number | undefined;
  let snapshotAfterMs = 90_000;
  let pollMs = 150;
  for (let index = 0; index < argv.length; index += 1) {
    const word = argv[index];
    const next = argv[index + 1];
    if (word === '--owner' && next !== undefined && /^[1-9]\d*$/.test(next)) {
      owner = Number(next);
      index += 1;
    } else if (word === '--snapshot-after-ms' && next !== undefined && /^\d+$/.test(next)) {
      snapshotAfterMs = Number(next);
      index += 1;
    } else if (word === '--poll-ms' && next !== undefined && /^[1-9]\d*$/.test(next)) {
      pollMs = Math.max(50, Number(next));
      index += 1;
    } else {
      return undefined;
    }
  }
  return owner === undefined ? undefined : { owner, snapshotAfterMs, pollMs };
}

function tool(command: string, args: readonly string[], timeoutMs: number): Promise<ToolResult> {
  return new Promise((done) => {
    execFile(command, [...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C' },
    }, (error, stdout, stderr) => {
      if (error === null) {
        done({ status: 0, stdout, stderr, timedOut: false });
        return;
      }
      const code = (error as { code?: unknown }).code;
      const status = typeof code === 'number' ? code : null;
      done({
        status,
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        timedOut: error.killed === true,
        ...(typeof code === 'string' ? { errorCode: code } : {}),
      });
    });
  });
}

function toolFailure(result: ToolResult): string {
  if (result.timedOut) return 'timed out';
  if (result.errorCode !== undefined) return result.errorCode;
  return `exit ${String(result.status)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function processTable(): Promise<{ ok: true; rows: Map<number, ProcessRow> } | { ok: false; reason: string }> {
  const result = await tool('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], 4000);
  if (result.status !== 0) return { ok: false, reason: `ps ${toolFailure(result)}` };
  const rows = new Map<number, ProcessRow>();
  for (const line of result.stdout.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 8) continue;
    const pid = Number(tokens[0]);
    const ppid = Number(tokens[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    const lstart = tokens.slice(2, 7).join(' ');
    const command = tokens.slice(7).join(' ');
    rows.set(pid, { pid, ppid, lstart, command });
  }
  return { ok: true, rows };
}

function isDescendant(rows: Map<number, ProcessRow>, pid: number, ancestor: number): boolean {
  const visited = new Set<number>();
  let current = rows.get(pid);
  while (current !== undefined && !visited.has(current.pid)) {
    if (current.ppid === ancestor) return true;
    visited.add(current.pid);
    current = rows.get(current.ppid);
  }
  return false;
}

function buildBinaryRow(rows: Map<number, ProcessRow>, owner: number): ProcessRow | undefined {
  for (const row of rows.values()) {
    if (row.pid === owner || !isDescendant(rows, row.pid, owner)) continue;
    if (row.command.split(/\s+/).some((word) => word === 'scripts/build-binary.ts' || word.endsWith('/scripts/build-binary.ts'))) return row;
  }
  return undefined;
}

function ownedProductsFolder(products: string): boolean {
  if (!isAbsolute(products) || basename(products) !== 'products') return false;
  const home = dirname(products);
  const stage = dirname(home);
  if (!basename(home).startsWith('home-') || !basename(stage).startsWith('madarch-build-binary-')) return false;
  try {
    if (!statSync(products).isDirectory()) return false;
    const realTemporary = realpathSync(tmpdir());
    return realpathSync(stage).startsWith(`${realTemporary}${sep}`);
  } catch { return false; }
}

function usableBinary(path: string): boolean {
  if (!isAbsolute(path)) return false;
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch { return false; }
}

function initIdentityOf(row: ProcessRow): InitIdentity | undefined {
  const tokens = row.command.trim().split(/\s+/);
  if (tokens.length !== 10) return undefined;
  const [binaryPath, command, homeFlag, products, portFlag, portText, templateFlag, template, jsonFlag, noOpenFlag] = tokens;
  if (binaryPath === undefined || command !== 'init' || homeFlag !== '--home' || products === undefined
      || portFlag !== '--port' || portText === undefined || templateFlag !== '--template' || template !== 'everything'
      || jsonFlag !== '--json' || noOpenFlag !== '--no-open') return undefined;
  if (!/^[1-9]\d*$/.test(portText)) return undefined;
  const port = Number(portText);
  if (port < 1 || port > 65535) return undefined;
  if (!ownedProductsFolder(products) || !usableBinary(binaryPath)) return undefined;
  return { pid: row.pid, ppid: row.ppid, lstart: row.lstart, binaryPath, products, port };
}

function sameArgument(tokens: readonly string[], flag: string, expected: string): boolean {
  const index = tokens.indexOf(flag);
  return index !== -1 && tokens[index + 1] === expected;
}

function roleOf(row: ProcessRow, init: InitIdentity): Role {
  const tokens = row.command.trim().split(/\s+/);
  if (tokens[0] === init.binaryPath && sameArgument(tokens, '--home', init.products) && sameArgument(tokens, '--port', String(init.port))) {
    if (tokens[1] === 'daemon-serve') return 'daemon';
    if (tokens[1] === '--role' && tokens[2] === 'api' && tokens[3] === 'daemon-serve') return 'api';
  }
  return 'other';
}

function killProbe(pid: number): 'present' | 'absent' | string {
  try {
    process.kill(pid, 0);
    return 'present';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return 'absent';
    if (code === 'EPERM') return 'present';
    return `no data (kill probe ${code ?? 'failed'})`;
  }
}

function readBounded(path: string, limit: number): string {
  const descriptor = openSync(path, 'r');
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - limit);
    const buffer = Buffer.alloc(Math.min(limit, size));
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(descriptor, buffer, offset, buffer.length - offset, start + offset);
      if (read <= 0) break;
      offset += read;
    }
    return buffer.subarray(0, offset).toString('utf8');
  } finally { closeSync(descriptor); }
}

function phaseLines(products: string): string[] {
  const lines: string[] = [];
  try {
    const entries = readdirSync(products).filter((name) => /^\.madarch-daemon-start-[A-Za-z0-9._-]+\.json$/.test(name));
    const phases: { phase: string; since: number }[] = [];
    for (const name of entries) {
      try {
        const value = JSON.parse(readFileSync(join(products, name), 'utf8')) as { phase?: unknown; since?: unknown };
        if (typeof value.phase === 'string' && PHASE_NAMES.has(value.phase) && typeof value.since === 'number' && Number.isFinite(value.since)) {
          phases.push({ phase: value.phase, since: value.since });
        }
      } catch { /* an unreadable phase file is no data, not an absent process */ }
    }
    phases.sort((left, right) => left.since - right.since);
    for (const item of phases) {
      lines.push(`phase ${item.phase} since ${new Date(item.since).toISOString()} age_s ${Math.max(0, (Date.now() - item.since) / 1000).toFixed(1)}`);
    }
    if (phases.length === 0) lines.push('phase files: no data');
  } catch {
    lines.push('phase files: no data (products folder not readable)');
  }
  try {
    const text = readBounded(join(products, '.madarch-daemon.log'), 128 * 1024);
    const records: { ns: bigint; line: string }[] = [];
    for (const raw of text.split('\n')) {
      if (raw.trim() === '') continue;
      try {
        const record = JSON.parse(raw) as Record<string, unknown>;
        const { pid, role, phase, edge, outcome, ns, pair } = record;
        if (!Number.isInteger(pid) || (pid as number) < 2) continue;
        if (role !== 'daemon' && role !== 'launcher' && role !== 'api') continue;
        if (typeof phase !== 'string' || !/^[a-z][a-z0-9.-]*$/.test(phase)) continue;
        if (edge !== 'begin' && edge !== 'terminal') continue;
        if (typeof ns !== 'string' || !/^\d+$/.test(ns)) continue;
        if (typeof pair !== 'string' || !/^\d+$/.test(pair)) continue;
        if (outcome !== undefined && (typeof outcome !== 'string' || !/^[a-z-]+$/.test(outcome))) continue;
        const result = outcome === undefined ? '' : ` ${outcome}`;
        records.push({ ns: BigInt(ns), line: `${ns} ns ${role} ${String(pid)} ${phase} ${edge}${result} (pair ${pair})` });
      } catch { /* an ordinary log line carries no phase record */ }
    }
    records.sort((left, right) => Number(left.ns - right.ns));
    for (const record of records.slice(-40)) lines.push(`log ${record.line}`);
    if (records.length === 0) lines.push('log phase records: no data');
  } catch {
    lines.push('log phase records: no data (daemon log not readable)');
  }
  return lines;
}

function callGraphOf(report: string): string {
  const graph = /(?:^|\n)Call graph:\n((?:[ \t]+[^\n]+\n)+)/.exec(report)?.[1];
  if (graph === undefined || graph.trim() === '') return 'no data (sample report held no call graph)';
  const lines = graph.trimEnd().split('\n').slice(0, 80);
  const text = lines.join('\n');
  return text.length > 12_000 ? `${text.slice(0, 12_000)}\n[truncated]` : text;
}

async function snapshotProcess(role: Role, pid: number, init: InitIdentity, workDir: string, table: Map<number, ProcessRow>): Promise<void> {
  const presence = killProbe(pid);
  if (presence === 'absent') {
    log(`snapshot ${role} pid ${pid}: not present (kill probe ESRCH); stacks and sockets: no data`);
    return;
  }
  if (presence !== 'present') {
    log(`snapshot ${role} pid ${pid}: ${presence}; stacks and sockets: no data`);
    return;
  }
  const row = table.get(pid);
  if (row === undefined) {
    log(`snapshot ${role} pid ${pid}: identity not confirmed in the process table; stacks and sockets: no data`);
    return;
  }
  const observed = initIdentityOf(row);
  const identity = role === 'init'
    ? (observed?.binaryPath === init.binaryPath && observed.products === init.products && observed.port === init.port)
    : roleOf(row, init) === role;
  if (!identity) {
    log(`snapshot ${role} pid ${pid}: command line did not confirm this identity; stacks and sockets: no data`);
    return;
  }
  log(`snapshot ${role} pid ${pid}: confirmed binary ${init.binaryPath}, home ${init.products}, port ${init.port}`);
  const sampleResult = process.platform === 'darwin'
    ? await (async () => {
        const file = join(workDir, `sample-${role}-${pid}.txt`);
        const result = await tool('/usr/bin/sample', [String(pid), '2', '10', '-file', file], 7000);
        if (result.status !== 0) return `no data (sample ${toolFailure(result)})`;
        try { return callGraphOf(readFileSync(file, 'utf8')); } catch { return 'no data (sample report unreadable)'; }
      })()
    : `no data (sample is macOS only; this probe runs on ${process.platform})`;
  log(`snapshot ${role} pid ${pid} call frames:\n${sampleResult}`);
  const listener = await tool(process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof',
    ['-nP', '-a', '-p', String(pid), `-iTCP:${init.port}`, '-sTCP:LISTEN', '-Fn'], 4000);
  if (listener.status === 0) {
    const holds = listener.stdout.split('\n').some((line) => line === `p${pid}`) && listener.stdout.includes(`:${init.port}`);
    log(`snapshot ${role} pid ${pid} port ${init.port}: ${holds ? `listening (lsof named pid ${pid})` : 'no data (lsof answered without naming this PID)'}`);
  } else if (listener.status === 1 && listener.stderr.trim() === '' && !listener.timedOut) {
    log(`snapshot ${role} pid ${pid} port ${init.port}: no matching listener (lsof exit 1, empty stderr)`);
  } else {
    log(`snapshot ${role} pid ${pid} port ${init.port}: no data (lsof ${toolFailure(listener)})`);
  }
}

async function takeSnapshot(init: InitIdentity, known: Map<number, KnownProcess>, workDir: string, sawInitAt: number): Promise<void> {
  log(`snapshot at ${new Date().toISOString()} (t+${((Date.now() - sawInitAt) / 1000).toFixed(1)}s from init appearance)`);
  const table = await processTable();
  if (!table.ok) {
    log(`snapshot process table: no data (${table.reason})`);
  }
  const confirmed: { role: Role; pid: number }[] = [];
  for (const entry of known.values()) {
    if (entry.role === 'build-binary' || entry.role === 'other') continue;
    confirmed.push({ role: entry.role, pid: entry.pid });
  }
  const productsLines = phaseLines(init.products);
  for (const line of productsLines) log(`snapshot ${line}`);
  if (table.ok) {
    await Promise.all(confirmed.map(({ role, pid }) => snapshotProcess(role, pid, init, workDir, table.rows)));
  } else {
    for (const { role, pid } of confirmed) log(`snapshot ${role} pid ${pid}: stacks and sockets: no data (process table unavailable)`);
  }
}

function lastObservation(known: Map<number, KnownProcess>): string[] {
  if (known.size === 0) return ['last observation: none (no process of the tree was identified)'];
  return [...known.values()].sort((left, right) => left.pid - right.pid).map((entry) =>
    `last observation: pid ${entry.pid} ppid ${entry.ppid} role ${entry.role} started ${entry.lstart} binary ${entry.binaryPath} first_seen ${new Date(entry.firstSeenAt).toISOString()} last_seen ${new Date(entry.lastSeenAt).toISOString()}`);
}

async function finalReport(reason: string, init: InitIdentity | undefined, sawInitAt: number | undefined, known: Map<number, KnownProcess>): Promise<void> {
  const now = Date.now();
  const since = sawInitAt === undefined ? 'init was never observed' : `t+${((now - sawInitAt) / 1000).toFixed(1)}s from init appearance`;
  log(`final at ${new Date().toISOString()} (${since}): ${reason}`);
  for (const line of lastObservation(known)) log(line);
  if (init === undefined) return;
  log(`remaining processes from the last observed tree of init pid ${init.pid}:`);
  for (const entry of [...known.values()].sort((left, right) => left.pid - right.pid)) {
    if (entry.role === 'build-binary') continue;
    const state = killProbe(entry.pid);
    if (state === 'present') {
      log(`remaining pid ${entry.pid} role ${entry.role} state present (kill probe ok)`);
    } else if (state === 'absent') {
      log(`remaining pid ${entry.pid} role ${entry.role} state not present (kill probe ESRCH)`);
    } else {
      log(`remaining pid ${entry.pid} role ${entry.role} state ${state}`);
    }
  }
  if (known.has(init.pid)) {
    for (const line of phaseLines(init.products)) log(`final ${line}`);
  }
}

async function main(): Promise<number> {
  const options = parseOptions(process.argv.slice(2));
  if (options === undefined) {
    console.error('usage: bun scripts/observe-startup.ts --owner <step shell pid> [--snapshot-after-ms <ms>] [--poll-ms <ms>]');
    return 2;
  }
  const workDir = mkdtempSync(join(tmpdir(), 'madarch-startup-observer-'));
  const known = new Map<number, KnownProcess>();
  let buildPid: number | undefined;
  let init: InitIdentity | undefined;
  let sawInitAt: number | undefined;
  let snapshotTaken = false;
  let stopRequested = false;
  let reason = 'build step ended';
  let tableFailureLogged = false;
  const stop = (): void => { stopRequested = true; };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  try {
    log(`watching step owner pid ${options.owner}; clock starts when init appears; snapshot after ${options.snapshotAfterMs} ms of that wait`);
    while (true) {
      if (stopRequested) break;
      const table = await processTable();
      const now = Date.now();
      if (!table.ok) {
        if (!tableFailureLogged) {
          tableFailureLogged = true;
          log(`process table: no data (${table.reason})`);
        }
        await sleep(options.pollMs);
        continue;
      }
      tableFailureLogged = false;
      const rows = table.rows;
      if (buildPid === undefined) {
        const found = buildBinaryRow(rows, options.owner);
        if (found !== undefined) {
          buildPid = found.pid;
          known.set(found.pid, {
            pid: found.pid, ppid: found.ppid, role: 'build-binary', lstart: found.lstart,
            binaryPath: found.command.split(/\s+/)[0] ?? 'build-binary', firstSeenAt: now, lastSeenAt: now,
          });
          log(`build-binary observed: pid ${found.pid} ppid ${found.ppid} started ${found.lstart}`);
        }
      }
      if (buildPid !== undefined) {
        const build = rows.get(buildPid);
        if (build === undefined) {
          const probe = killProbe(buildPid);
          if (probe === 'absent') {
            reason = `build-binary pid ${buildPid} is no longer present`;
            break;
          }
          if (probe !== 'present') reason = `build-binary pid ${buildPid}: ${probe}`;
        } else {
          const buildEntry = known.get(buildPid);
          if (buildEntry !== undefined) buildEntry.lastSeenAt = now;
          if (init === undefined) {
            for (const row of rows.values()) {
              if (row.ppid !== buildPid) continue;
              const candidate = initIdentityOf(row);
              if (candidate === undefined) continue;
              init = candidate;
              sawInitAt = now;
              known.set(init.pid, {
                pid: init.pid, ppid: init.ppid, role: 'init', lstart: init.lstart,
                binaryPath: init.binaryPath, firstSeenAt: now, lastSeenAt: now,
              });
              log(`t+0.0s init appeared at ${new Date(now).toISOString()}: pid ${init.pid} ppid ${init.ppid} started ${init.lstart} binary ${init.binaryPath} home ${init.products} port ${init.port}`);
              break;
            }
          }
        }
      }
      if (init !== undefined && sawInitAt !== undefined) {
        const initRow = rows.get(init.pid);
        const initObserved = initRow === undefined ? undefined : initIdentityOf(initRow);
        const sameInit = initObserved !== undefined && initObserved.binaryPath === init.binaryPath
          && initObserved.products === init.products && initObserved.port === init.port;
        const elapsed = now - sawInitAt;
        if (sameInit) {
          const entry = known.get(init.pid);
          if (entry !== undefined) entry.lastSeenAt = now;
          for (const row of rows.values()) {
            if (row.pid === init.pid || !isDescendant(rows, row.pid, init.pid)) continue;
            const existing = known.get(row.pid);
            if (existing !== undefined) {
              existing.lastSeenAt = now;
              continue;
            }
            const role = roleOf(row, init);
            const binaryPath = row.command.trim().split(/\s+/)[0] ?? '';
            known.set(row.pid, {
              pid: row.pid, ppid: row.ppid, role, lstart: row.lstart,
              binaryPath, firstSeenAt: now, lastSeenAt: now,
            });
            log(`t+${(elapsed / 1000).toFixed(1)}s process appeared at ${new Date(now).toISOString()}: pid ${row.pid} ppid ${row.ppid} role ${role} started ${row.lstart} binary ${binaryPath} home ${init.products} port ${init.port}`);
          }
          if (!snapshotTaken && elapsed >= options.snapshotAfterMs) {
            snapshotTaken = true;
            await takeSnapshot(init, known, workDir, sawInitAt);
          }
        } else {
          const probe = killProbe(init.pid);
          if (probe === 'absent') {
            reason = `init pid ${init.pid} is no longer present (kill probe ESRCH)`;
            break;
          }
          // Present but not confirmed by ps, or probe refused: no data, never "absent".
          if (!snapshotTaken && elapsed >= options.snapshotAfterMs) {
            snapshotTaken = true;
            await takeSnapshot(init, known, workDir, sawInitAt);
          }
        }
      }
      await sleep(options.pollMs);
    }
    await finalReport(reason, init, sawInitAt, known);
    return 0;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

process.exitCode = await main();
