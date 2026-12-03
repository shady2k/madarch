/**
 * The entity-relations model (madarch-47vw.18): one neutral fixture holds every shape the block must draw — an entity no
 * link reaches, a cycle, a link from a box to itself, two links between the same boxes through different rows, and the
 * rows and links the answer cannot draw. The declaration the template writes is read as data, so the same case also holds
 * the parameters' defaults.
 */
import { describe, expect, test } from 'bun:test';
import { relationsOf } from './entity-relations-model.js';

const service = (id: string, label: string) => ({ id, kind: 'demo.service', label });
const port = (id: string, label: string) => ({ id, kind: 'demo.port', label });

/** One answer as a template asks it: boxes with their rows, the rows' own links, and the links at the section's level. */
const data = {
  boxes: [
    {
      node: service('a', 'Alpha'),
      rows: { edges: [
        { node: port('a1', 'http'), marks: ['required'], to: { edges: [{ node: service('b', 'Beta') }] } },
      ] },
    },
    {
      node: service('b', 'Beta'),
      rows: { edges: [
        { node: port('b1', 'grpc'), marks: ['stable', 'unique'], to: { edges: [] } },
        { node: port('b2', 'events'), marks: [], to: { edges: [] } },
      ] },
    },
    // A box no link reaches at all: the picture draws it, alone.
    { node: service('c', 'Gamma'), rows: { edges: [] } },
    // The same box answered twice is one box.
    { node: service('a', 'Alpha'), rows: { edges: [] } },
    // A row the graph names no entity for is counted, never drawn anonymously.
    { node: { kind: 'demo.service', label: 'nameless' }, rows: { edges: [] } },
  ],
  links: [
    { from: 'a', to: 'b', label: 'calls' },
    { from: 'b', to: 'b' },
    { from: 'a1', to: 'b1' },
    { from: 'a', to: 'b2' },
    // An end the answer does not hold: counted under the picture.
    { from: 'gone', to: 'a' },
  ],
};

const params = {
  nodesPath: 'boxes',
  nodePath: 'node',
  fieldsPath: 'rows.edges',
  fieldPath: 'node',
  fieldMarksPath: 'marks',
  fieldEdgesPath: 'to.edges',
  edgeToPath: 'node.id',
  edgesPath: 'links',
};

describe('the entity-relations model', () => {
  test('it draws every box, the rows inside them and the marks a row is named with', () => {
    const model = relationsOf(data, params);
    expect(model.nodes.map((node) => [node.id, node.kind, node.label])).toEqual([
      ['a', 'demo.service', 'Alpha'],
      ['b', 'demo.service', 'Beta'],
      ['c', 'demo.service', 'Gamma'],
    ]);
    expect(model.nodes.map((node) => node.fields.map((field) => [field.id, field.label, field.marks]))).toEqual([
      [['a1', 'http', ['required']]],
      [['b1', 'grpc', ['stable', 'unique']], ['b2', 'events', []]],
      [],
    ]);
  });

  test('a link from a row, a cycle, a self link and two links through different rows all stay', () => {
    const model = relationsOf(data, params);
    expect(model.edges).toEqual([
      { from: { node: 'a' }, to: { node: 'b' }, label: 'calls' },
      { from: { node: 'b' }, to: { node: 'b' } },
      { from: { node: 'a', field: 'a1' }, to: { node: 'b', field: 'b1' } },
      { from: { node: 'a' }, to: { node: 'b', field: 'b2' } },
      // The row's own link: its source is the row it was listed under, its end the box the row names.
      { from: { node: 'a', field: 'a1' }, to: { node: 'b' } },
    ]);
  });

  test('a row and a link the answer cannot draw are counted, not dropped quietly', () => {
    const model = relationsOf(data, params);
    expect(model.missing).toEqual({ rows: 1, edges: 1, pages: 0 });
  });

  test('the parameters a template leaves out are the graph entity’s own names', () => {
    const plain = {
      boxes: [{ id: 'one', kind: 'demo.service', label: 'One', rows: [{ id: 'one-row', label: 'row' }] }],
      links: [{ from: 'one', to: 'one-row' }],
    };
    const model = relationsOf(plain, { nodesPath: 'boxes', fieldsPath: 'rows', edgesPath: 'links' });
    expect(model.nodes).toEqual([{ id: 'one', kind: 'demo.service', label: 'One', fields: [{ id: 'one-row', kind: '', label: 'row', marks: [] }] }]);
    expect(model.edges).toEqual([{ from: { node: 'one' }, to: { node: 'one', field: 'one-row' } }]);
    expect(model.missing).toEqual({ rows: 0, edges: 0, pages: 0 });
  });

  test('an answer holding no list of boxes is an empty picture, and no error', () => {
    expect(relationsOf({ boxes: null }, params)).toEqual({ nodes: [], edges: [], missing: { rows: 0, edges: 0, pages: 0 } });
    expect(relationsOf(null, params)).toEqual({ nodes: [], edges: [], missing: { rows: 0, edges: 0, pages: 0 } });
  });

  test('a list the question cut short is counted, not shown as the whole one', () => {
    const cut = {
      boxes: { edges: [{ node: service('a', 'Alpha'), rows: { edges: [] } }], pageInfo: { hasNextPage: false } },
      links: { edges: [{ from: 'a', to: 'a' }], pageInfo: { hasNextPage: true } },
    };
    const model = relationsOf(cut, { nodesPath: 'boxes.edges', nodePath: 'node', edgesPath: 'links.edges' });
    expect(model.nodes.map((node) => node.id)).toEqual(['a']);
    expect(model.missing.pages).toBe(1);
    // The page info the template does not ask for is no cut: the block does not guess one.
    expect(relationsOf(cut, { nodesPath: 'boxes.edges', nodePath: 'node', edgesPath: 'links.edges', morePath: '' }).missing.pages).toBe(0);
  });

  test('the same link answered twice is drawn once', () => {
    const model = relationsOf({ ...data, links: [...data.links, { from: 'a', to: 'b', label: 'calls' }] }, params);
    expect(model.edges.filter((edge) => edge.label === 'calls')).toHaveLength(1);
  });
});
