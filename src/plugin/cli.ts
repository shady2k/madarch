import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeTrace, openTrace, runInTrace, withSpanSync } from '../obs/trace.js';
import { checkConformance } from './conformance.js';
import { runUnits } from './host.js';
import type { PluginUnitRequest } from './protocol.js';

interface PluginInput {
  readonly dir: string;
  readonly repo?: string;
  readonly work?: string;
  readonly units: readonly PluginUnitRequest[];
}

async function withWork<T>(input: PluginInput, run: (work: string) => Promise<T>): Promise<T> {
  const work = input.work === undefined ? mkdtempSync(join(tmpdir(), 'madarch-plugin-')) : resolve(input.work);
  let trace: ReturnType<typeof openTrace> | undefined;
  try {
    trace = openTrace({ store: work, runId: `plugin-${String(process.pid)}` });
    return await runInTrace(trace, () => run(work));
  } finally {
    try {
      if (trace !== undefined) closeTrace(trace);
    } finally {
      if (input.work === undefined) withSpanSync('fs.remove', { 'file.path': work }, () => rmSync(work, { recursive: true, force: true }));
    }
  }
}

function cgroupOptions() {
  const cgroupParent = process.env.MADARCH_PLUGIN_CGROUP;
  return cgroupParent === undefined ? {} : { cgroupParent };
}

export async function checkPlugin(input: PluginInput) {
  return await withWork(input, async work => ({
    work,
    ...await checkConformance({
      pluginFolder: resolve(input.dir), store: work, workRoot: work,
      ...(input.repo === undefined ? {} : { repository: input.repo }),
      ...(input.units.length === 0 ? {} : { units: input.units }),
      ...cgroupOptions(),
    }),
  }));
}

export async function runPlugin(input: PluginInput & { repo: string; plugins: number; unitsPerPlugin: number }) {
  return await withWork(input, async work => {
    const plugins = await runUnits({
      repository: input.repo, store: work, workRoot: work, trust: 'production',
      settings: { pluginsAtOnce: input.plugins, unitsPerPlugin: input.unitsPerPlugin },
      ...cgroupOptions(),
    }, input.units.map(unit => ({ pluginFolder: resolve(input.dir), unit })));
    return { work, ok: plugins.every(plugin => plugin.units.every(unit => unit.state === 'extracted')), plugins };
  });
}
