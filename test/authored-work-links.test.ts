import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { updateProductCatalogue } from '../src/product/manifest.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument, isMap, isSeq } from 'yaml';
import { CATALOG_FILES } from '../src/knowledge/catalog-assets.js';
import { starterTemplateOf } from '../src/knowledge/starter-templates.js';
import { createDraft } from '../src/product/draft.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { validateProductManifests } from '../src/graph/manifest-publication.js';
import { createManifestWatch } from '../src/product/manifest-watch.js';
import { publishValidatedManifests } from '../src/graph/manifest-publication.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { activateTestProduct, prepareTestProduct } from './prepared-server.js';

test('a delegated person-authored milestone links existing tasks through declared edges and records delegation', async () => {
  const home = mkdtempSync(join(tmpdir(), 'authored-work-links-'));
  const env = gitEnv(SAMPLE_IDENTITY);
  const template = {
    ...starterTemplateOf('everything')!, id: 'planning-links-test',
    kinds: ['milestone', 'native-task', 'task', 'person'],
  };
  const draft = createDraft({ home, name: 'planning-links', template: template.id, templates: [template], gitEnv: env });
  if (draft.outcome !== 'created') throw new Error(`${home}:1: ${JSON.stringify(draft)}`);
  const milestoneFile = join(draft.folder, 'madarch/kinds/work/planning/milestone.yaml');
  writeFileSync(milestoneFile, readFileSync(milestoneFile, 'utf8').replace('origin: person\n', ''));
  const closePreparation = await prepareTestProduct(draft.folder, home);
  const app = join(home, 'app-test');
  mkdirSync(app);
  writeFileSync(join(app, 'index.html'), '<!doctype html>');
  const errors: string[] = [];
  const server = await startServer({
    productHome: home, appFolder: app, knowledgeRoot: knowledgeRootOf(home), port: 0, env, fillProcess: false,
    log: () => {}, errorLog: line => errors.push(line),
  });
  const product = `${server.url}/products/planning-links`;
  const base = `${product}/api/entities`;
  const issue = async (name: string, actions: string[], kinds: string[]) => {
    const response = await browserFetch(`${product}/api/access-tokens`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        name, productScope: 'current', actions, kinds, expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    return await response.json() as { token: string; access: { id: string; delegatedBy: string } };
  };
  const delegated = (token: string, url: string, method: string, body: object) => fetch(url, {
    method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const graphql = async (query: string, variables: Record<string, unknown>) => {
    const response = await browserFetch(`${product}/graphql`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const answer = await response.json() as { data?: Record<string, any>; errors?: unknown };
    expect(answer.errors, JSON.stringify(answer.errors)).toBeUndefined();
    return answer.data!;
  };
  try {
    const createTask = async (title: string) => {
      const response = await browserFetch(`${product}/api/work`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, words: title }),
      });
      const answer = await response.json() as { uid: string };
      expect(response.status, JSON.stringify(answer)).toBe(201);
      return answer.uid;
    };
    const [firstTask, secondTask, creator, updater, reader, outsider] = await Promise.all([
      createTask('First task'), createTask('Second task'),
      issue('Milestone planner', ['read', 'create'], ['milestone']),
      issue('Milestone linker', ['read', 'update'], ['milestone']),
      issue('Milestone reader', ['read'], ['milestone']),
      issue('Task-only planner', ['read', 'create'], ['task']),
    ]);
    const before = await delegated(creator.token, base, 'POST', { kind: 'milestone', values: { name: 'before' } });
    expect(before.status, await before.clone().text()).toBe(400);
    const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(draft.folder, knowledgeRootOf(home))), connectOnly: true });
    const watcher = createManifestWatch([], async value => { await publishValidatedManifests(owner, value); }, line => errors.push(line));
    try {
      const upgrade = updateProductCatalogue({ productFolder: draft.folder });
      expect(upgrade.exit).toBe(0);
      expect(readFileSync(milestoneFile, 'utf8')).toContain('origin: person\n');
      await watcher.refresh(draft.folder);
    } finally { watcher.stop(); await owner.close(); }

    const blockedByAction = await delegated(reader.token, base, 'POST', {
      kind: 'milestone', values: { name: '0.2.6' },
    });
    expect(blockedByAction.status, await blockedByAction.clone().text()).toBe(403);
    expect(await blockedByAction.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    const blockedByKind = await delegated(outsider.token, base, 'POST', {
      kind: 'milestone', values: { name: '0.2.7' },
    });
    expect(blockedByKind.status, await blockedByKind.clone().text()).toBe(403);
    expect(await blockedByKind.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });

    const createdResponse = await delegated(creator.token, base, 'POST', {
      kind: 'milestone', values: { name: '0.2.5' },
      links: [{ edge: 'parent', side: 'to', target: firstTask }],
    });
    expect(createdResponse.status, await createdResponse.clone().text()).toBe(201);
    const created = await createdResponse.json() as {
      entity: { uid: string }; delegation: { id: string; client: string; delegatedBy: string; confirmedBy: string };
    };
    expect(created.delegation).toEqual({
      id: creator.access.id, client: 'Milestone planner', delegatedBy: creator.access.delegatedBy, confirmedBy: 'delegated-token',
    });
    const milestone = created.entity.uid;

    const updatedResponse = await delegated(updater.token, `${base}/${milestone}`, 'PATCH', {
      kind: 'milestone', links: [{ edge: 'blocks', side: 'from', target: secondTask }],
    });
    expect(updatedResponse.status, await updatedResponse.clone().text()).toBe(200);
    const updated = await updatedResponse.json() as { delegation: { id: string; client: string; confirmedBy: string } };
    expect(updated.delegation).toMatchObject({ id: updater.access.id, client: 'Milestone linker', confirmedBy: 'delegated-token' });

    const local = (body: object) => browserFetch(base, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'milestone', ...body }),
    });
    const [unknownEdge, wrongSide, missingTarget, missingDiscriminator, systemEdge, ...deniedEdges] = await Promise.all([
      local({ values: { name: 'refused-1' }, links: [{ edge: 'not-an-edge', target: firstTask }] }),
      local({ values: { name: 'refused-2' }, links: [{ edge: 'work-executor', side: 'to', target: firstTask }] }),
      local({ values: { name: 'refused-3' }, links: [{ edge: 'parent', side: 'to', target: '00000000-0000-4000-8000-000000000000' }] }),
      local({ values: { name: 'refused-4' }, links: [{ edge: 'linksTo', target: firstTask }] }),
      local({ values: { name: 'refused-5' }, links: [{ edge: 'system.merge-member', side: 'to', target: firstTask }] }),
      ...['work-reservation-root', 'work-reservation-holder', 'work-reservation-member', 'work-order-exception-task', 'work-order-exception-author'].map(edge =>
        delegated(updater.token, `${base}/${milestone}`, 'PATCH', { kind: 'milestone', links: [{ edge, target: firstTask }] })),
    ]);
    expect(unknownEdge.status, await unknownEdge.clone().text()).toBe(400);
    expect(await unknownEdge.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/links/0/edge' } });
    expect(wrongSide.status, await wrongSide.clone().text()).toBe(400);
    expect(await wrongSide.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/links/0/side' } });
    expect(missingTarget.status, await missingTarget.clone().text()).toBe(404);
    expect(await missingTarget.json()).toMatchObject({ error: { code: 'TARGET_UNAVAILABLE', path: '/links/0/target' } });
    expect(missingDiscriminator.status, await missingDiscriminator.clone().text()).toBe(400);
    expect(await missingDiscriminator.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/links/0/discriminator' } });
    for (const denied of deniedEdges) expect(denied.status, await denied.clone().text()).toBe(400);
    expect(systemEdge.status, await systemEdge.clone().text()).toBe(400);
    expect(await systemEdge.json()).toMatchObject({ error: { code: 'INVALID_ARGUMENT', path: '/links/0/edge' } });

    const page = await graphql(
      `query ($id: ID!) {
        entity(id: $id) {
          id
          details { name assertions { selected delegation { client confirmedBy } } }
          ... on KindMilestone {
            name
            parentOf(first: 10) { totalCount edges { node { node { id } assertions { selected delegation { client confirmedBy } } } } }
            blocks(first: 10) { totalCount edges { node { node { id } assertions { selected delegation { client confirmedBy } } } } }
          }
        }
      }`,
      { id: milestone },
    );
    expect(page['entity']['name']).toBe('0.2.5');
    expect(page['entity']['details']).toEqual(expect.arrayContaining([
      { name: 'name', assertions: expect.arrayContaining([
        { selected: true, delegation: { client: 'Milestone planner', confirmedBy: 'delegated-token' } },
      ]) },
    ]));
    expect(page['entity']['parentOf']).toMatchObject({
      totalCount: 1,
      edges: [{ node: {
        node: { id: firstTask },
        assertions: expect.arrayContaining([{ selected: true, delegation: { client: 'Milestone planner', confirmedBy: 'delegated-token' } }]),
      } }],
    });
    expect(page['entity']['blocks']).toMatchObject({
      totalCount: 1,
      edges: [{ node: {
        node: { id: secondTask },
        assertions: expect.arrayContaining([{ selected: true, delegation: { client: 'Milestone linker', confirmedBy: 'delegated-token' } }]),
      } }],
    });
  } finally {
    try { await server.stop(); } finally {
      try { await closePreparation?.(); } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }
}, 60_000);

test('Dec 5 planning kinds upgraded via --kinds-only allow delegated milestone creation with criterion, links and duplicate guard', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dec5-work-links-'));
  const env = gitEnv(SAMPLE_IDENTITY);
  const template = {
    ...starterTemplateOf('everything')!, id: 'dec5-links-test',
    kinds: ['milestone', 'epic', 'feature', 'stage', 'task', 'comment', 'person'],
  };
  const draft = createDraft({ home, name: 'dec5-links', template: template.id, templates: [template], gitEnv: env });
  if (draft.outcome !== 'created') throw new Error(`${home}:1: ${JSON.stringify(draft)}`);

  const catalogPath = join(draft.folder, 'madarch/catalog.yaml');
  const catalogDoc = parseDocument(readFileSync(catalogPath, 'utf8'));
  catalogDoc.deleteIn(['catalog', 'concept-authorities']);
  catalogDoc.deleteIn(['catalog', 'concept-prefixes']);
  for (const rel of ['blocks', 'work-executor', 'work-order-exception-task', 'work-reservation-member', 'work-reservation-root']) {
    catalogDoc.deleteIn(['catalog', 'relations', rel]);
  }
  catalogDoc.deleteIn(['semantic-bindings', 'work-comment']);
  catalogDoc.deleteIn(['semantic-bindings', 'work-queue']);
  const strippedEdges = new Set(['parent', 'blocks', 'appliesTo', 'work-executor']);
  const edges = catalogDoc.get('edges', true);
  if (isSeq(edges)) {
    edges.items = edges.items.filter((item: unknown) => !isMap(item) || !strippedEdges.has(String(item.get('name'))));
  }
  writeFileSync(catalogPath, catalogDoc.toString({ lineWidth: 0 }));
  for (const kind of ['epic', 'feature', 'milestone', 'stage'] as const) {
    const legacy = readFileSync(new URL(`./fixtures/catalogue-update/dec5-planning/${kind}.yaml`, import.meta.url), 'utf8');
    writeFileSync(join(draft.folder, `madarch/kinds/work/planning/${kind}.yaml`), legacy);
  }
  writeFileSync(
    join(draft.folder, 'madarch/kinds/work/execution/task.yaml'),
    readFileSync(new URL('./fixtures/catalogue-update/dec5-planning/task.yaml', import.meta.url), 'utf8'),
  );
  const initialValidation = validateProductManifests(draft.folder);
  expect(initialValidation.ok, initialValidation.ok ? '' : JSON.stringify(initialValidation.findings)).toBe(true);

  const closePreparation = await prepareTestProduct(draft.folder, home);
  const app = join(home, 'app-test');
  mkdirSync(app);
  writeFileSync(join(app, 'index.html'), '<!doctype html>');
  const errors: string[] = [];
  const server = await startServer({
    productHome: home, appFolder: app, knowledgeRoot: knowledgeRootOf(home), port: 0, env, fillProcess: false,
    log: () => {}, errorLog: line => errors.push(line),
  });
  const product = `${server.url}/products/dec5-links`;
  const base = `${product}/api/entities`;
  try {
    const createTask = async (key: string, title: string) => {
      const response = await browserFetch(base, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'task', values: { tracker: 'local', key, title, status: 'open' } }),
      });
      const body = await response.json() as { entity: { uid: string } };
      expect(response.status, JSON.stringify(body)).toBe(201);
      return body.entity.uid;
    };
    const [firstTask, secondTask] = await Promise.all([
      createTask('TASK-1', 'Existing task 1'),
      createTask('TASK-2', 'Existing task 2'),
    ]);
    const issue = async (name: string, actions: string[], kinds: string[]) => {
      const response = await browserFetch(`${product}/api/access-tokens`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, productScope: 'current', actions, kinds, expiresAt: new Date(Date.now() + 60_000).toISOString() }),
      });
      expect(response.status).toBe(201);
      return (await response.json() as { token: string }).token;
    };
    const [creatorToken, linkerToken] = await Promise.all([
      issue('Milestone planner', ['read', 'create'], ['milestone']),
      issue('Milestone linker', ['read', 'update'], ['milestone']),
    ]);

    const beforeUpgrade = await fetch(base, {
      method: 'POST', headers: { authorization: 'Bearer ' + creatorToken, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'milestone', values: { name: 'before' } }),
    });
    expect(beforeUpgrade.status).toBe(400);

    const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(draft.folder, knowledgeRootOf(home))), connectOnly: true });
    const watcher = createManifestWatch([], async value => {
      await activateTestProduct(draft.folder, home);
      await publishValidatedManifests(owner, value);
    }, line => errors.push(line));
    try {
      const upgrade = updateProductCatalogue({ productFolder: draft.folder, kindsOnly: true });
      expect(upgrade).toMatchObject({ exit: 0, errors: [] });
      expect(readFileSync(join(draft.folder, 'madarch/kinds/work/planning/milestone.yaml'), 'utf8')).toBe(CATALOG_FILES['work/planning/milestone.yaml']!);
      expect(validateProductManifests(draft.folder).ok).toBe(true);
      await watcher.refresh(draft.folder);
    } finally { watcher.stop(); await owner.close(); }

    const createdRes = await fetch(base, {
      method: 'POST', headers: { authorization: 'Bearer ' + creatorToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        kind: 'milestone',
        values: { name: '0.3.0-dec5', criterion: 'Criterion verified' },
        links: [{ edge: 'parent', side: 'to', target: firstTask }],
      }),
    });
    expect(createdRes.status, await createdRes.clone().text()).toBe(201);
    const milestone = ((await createdRes.json()) as { entity: { uid: string } }).entity.uid;

    const duplicateRes = await fetch(base, {
      method: 'POST', headers: { authorization: 'Bearer ' + creatorToken, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'milestone', values: { name: '0.3.0-dec5', criterion: 'Duplicate' } }),
    });
    expect(duplicateRes.status).toBe(409);

    for (const _attempt of [1, 2]) {
      const patchRes = await fetch(`${base}/${milestone}`, {
        method: 'PATCH', headers: { authorization: 'Bearer ' + linkerToken, 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'milestone', links: [{ edge: 'blocks', side: 'from', target: secondTask }] }),
      });
      expect(patchRes.status, await patchRes.clone().text()).toBe(200);
    }

    const gqlRes = await browserFetch(`${product}/graphql`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: `query ($id: ID!) {
          entity(id: $id) {
            id
            details { name value assertions { selected source { id kind label } author { id kind label } delegation { client confirmedBy } } }
            ... on KindMilestone {
              name
              criterion
              parentOf(first: 10) { totalCount edges { node { node { id } assertions { selected delegation { client confirmedBy } } } } }
              blocks(first: 10) { totalCount edges { node { node { id } assertions { selected delegation { client confirmedBy } } } } }
            }
          }
        }`,
        variables: { id: milestone },
      }),
    });
    expect(gqlRes.status).toBe(200);
    const gqlBody = await gqlRes.json() as { data: { entity: Record<string, any> } };
    expect(gqlBody.data.entity['name']).toBe('0.3.0-dec5');
    expect(gqlBody.data.entity['criterion']).toBe('Criterion verified');
    expect(gqlBody.data.entity['parentOf']).toMatchObject({ totalCount: 1, edges: [{ node: { node: { id: firstTask } } }] });
    expect(gqlBody.data.entity['blocks']).toMatchObject({ totalCount: 1, edges: [{ node: { node: { id: secondTask } } }] });
    expect(gqlBody.data.entity['details']).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: 'criterion',
        value: 'Criterion verified',
        assertions: expect.arrayContaining([
          expect.objectContaining({
            selected: true,
            source: expect.objectContaining({ kind: 'person' }),
            author: expect.objectContaining({ kind: 'person' }),
            delegation: { client: 'Milestone planner', confirmedBy: 'delegated-token' },
          }),
        ]),
      }),
    ]));
  } finally {
    try { await server.stop(); } finally {
      try { await closePreparation?.(); } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }
}, 60_000);
