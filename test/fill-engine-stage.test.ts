import { expect, test } from 'bun:test';
import { fillSteps } from '../src/fill/steps.js';
import { createEngineStageRegistry } from '../src/fill/stages/engine.js';
import { createStageRegistry, registerDeclaredStages } from '../src/fill/stages/index.js';
import { DECLARED_STAGES } from '../src/fill/stages/declarations.js';
import { DEFAULT_ORCHESTRATOR_LIMITS } from '../src/fill/orchestrator.js';
import { DEFAULT_SPLIT_BOUNDS, DEFAULT_STAGE_DEFAULTS } from '../src/fill/stage.js';
import { Type } from 'typebox';
import { pluginTurnStageDeclaration } from '../src/fill/stages/plugin-turn-declaration.js';
import { importStatementsOf } from '../scripts/check/architecture/imports.js';
import { repositoryRoot } from '../scripts/check/architecture/sources.js';
import { STARTER_WORKFLOWS } from '../src/knowledge/starter-workflows.js';
import { parseWorkflows } from '../src/product/manifest/workflows.js';

test('ordinary declared plugins are the only executable engine stage', () => {
  expect(fillSteps()).toEqual(['plugin-turns']);
  expect(createEngineStageRegistry().all().map((stage) => stage.id)).toEqual(['plugin-turns']);
  expect(createStageRegistry({}).all()).toEqual([]);
  expect(STARTER_WORKFLOWS.find((workflow) => workflow.name === 'first-fill')?.stages).toEqual(['plugin-turns']);
});

test('native repository passes cannot be enabled as workflow stages', () => {
  const parsed = parseWorkflows('workflows:\n  first-fill:\n    status: implemented\n    stages: [repository-tree, repository-history]\n', '/product/madarch/workflows.yaml');
  expect(parsed.workflows.size).toBe(0);
  expect(parsed.findings).toHaveLength(2);
  expect(parsed.findings.map((finding) => finding.message)).toEqual([
    'workflow "first-fill" stage "repository-history": the engine\'s stage registry holds no stage "repository-history" (its stages are plugin-turns)',
    'workflow "first-fill" stage "repository-tree": the engine\'s stage registry holds no stage "repository-tree" (its stages are plugin-turns)',
  ]);
});

test('the plugin turn declares itself once, and the run\'s split bounds are the stage contract\'s', () => {
  // What a workflow validation reads, stated by the declaration the engine's registry holds: a value that moved with a
  // different id, capability, barrier unit or default concurrency is a workflow that names a stage no run plans.
  const declaration = pluginTurnStageDeclaration(3);
  expect(declaration.id).toBe('plugin-turns');
  expect(declaration.version).toBe(18);
  expect(declaration.consumes).toEqual({ required: [], optional: [] });
  expect(declaration.produces).toEqual([{ kind: 'plugin-claim', schemaVersion: 1, scope: 'product' }]);
  expect(declaration.after).toEqual([]);
  expect(declaration.finalizesDeferred).toBe('finalize-retirements');
  expect(declaration.defaults.concurrency).toBe(3);
  expect(declaration.defaults.config).toEqual({});
  // The registry declares the same stage a run would wire, and the orchestrator's own defaults are the contract's
  // numbers rather than a second copy of them (madarch-56a80).
  const declared = pluginTurnStageDeclaration(1);
  const engine = createEngineStageRegistry().all()[0]!;
  const stated = (stage: typeof engine): Record<string, unknown> => Object.fromEntries(
    (['id', 'version', 'consumes', 'produces', 'after', 'finalizesDeferred', 'configSchema', 'defaults'] as const).map((field) => [field, stage[field]]),
  );
  expect(stated(engine)).toEqual(stated(declared as unknown as typeof engine));
  expect(DEFAULT_ORCHESTRATOR_LIMITS.maxSplitChildren).toBe(DEFAULT_SPLIT_BOUNDS.fanout);
  expect(DEFAULT_ORCHESTRATOR_LIMITS.maxSplitDepth).toBe(DEFAULT_SPLIT_BOUNDS.depth);
});

test('the stage that runs reads its run configuration and never the orchestrator', () => {
  const statements = importStatementsOf(repositoryRoot(), 'src/fill/plugin-turns.ts').map((statement) => statement.specifier);
  expect(statements.filter((specifier) => specifier.endsWith('/orchestrator.js'))).toEqual([]);
  expect(statements).toContain('./stage.js');
});

test('one list of declared stages feeds the manifest check and the run, and a stage cannot declare one thing and run another', () => {
  // A stage added to the engine's one list is a stage a workflow may name *and* a stage a run knows: the executable
  // registry's bodies are keyed by the list's own ids, so the two cannot part company (madarch-56a80, ALX-3188).
  const fixture = {
    id: 'fixture-stage',
    declare: () => ({
      id: 'fixture-stage',
      version: 1,
      consumes: { required: [], optional: [] },
      produces: [],
      after: [],
      configSchema: Type.Object({}),
      defaults: { ...DEFAULT_STAGE_DEFAULTS },
    }),
  };
  const declared = createEngineStageRegistry([...DECLARED_STAGES, fixture]);
  expect(declared.all().map((stage) => stage.id)).toEqual(['fixture-stage', 'plugin-turns']);
  // The declaration a validation holds has no body at all: a reader cannot drive a stage it only names.
  expect('plan' in declared.all()[0]!).toBe(false);
  expect('execute' in declared.all()[0]!).toBe(false);

  const body = (id: string) => ({
    id,
    version: 1,
    consumes: { required: [], optional: [] },
    produces: [],
    after: [],
    configSchema: Type.Object({}),
    defaults: { ...DEFAULT_STAGE_DEFAULTS },
    plan: () => ({ units: [] }),
    execute: () => { throw new Error('a declared fixture stage is never run'); },
  });
  const executable = registerDeclaredStages({}, [fixture], { 'fixture-stage': () => body('fixture-stage') });
  expect(executable.all().map((stage) => stage.id)).toEqual(['fixture-stage']);

  // The workflow check and the run read the same list: the stage is known to the one and present in the other.
  const parsed = parseWorkflows('workflows:\n  first-fill:\n    status: implemented\n    stages: [fixture-stage]\n', '/product/madarch/workflows.yaml', declared);
  expect(parsed.findings).toEqual([]);
  expect(parsed.workflows.get('first-fill')?.stages).toEqual(['fixture-stage']);

  // A body that registers another stage's id is refused rather than run.
  expect(() => registerDeclaredStages({}, [fixture], { 'fixture-stage': () => body('other-stage') })).toThrow(
    'the body registered for the declared stage "fixture-stage" builds the stage "other-stage"',
  );
});
