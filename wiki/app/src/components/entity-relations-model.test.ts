/**
 * The entity-relations model (madarch-47vw.18): one neutral fixture holds every shape the block must draw — an entity no
 * link reaches, a cycle, a link from a box to itself, two links between the same boxes through different rows, two
 * constraints between the very same ends, and the rows and links the answer cannot draw. The declaration the template
 * writes is read as data, so the same case also holds the parameters' defaults.
 */
import { describe, expect, test } from 'bun:test';
import { relationsOf } from './entity-relations-model.js';

const service = (id: string, label: string) => ({ id, kind: 'demo.service', label });
const port = (id: string, label: string) => ({ id, kind: 'demo.port', label });

test('projected links attach to field ports even when the same entity is also a box', () => {
  const a = service('a', 'Alpha');
  const b = service('b', 'Beta');
  const model = relationsOf({ edges: [
    { node: { rowType: 'BOX', entity: a } },
    { node: { rowType: 'BOX', entity: b } },
    { node: { rowType: 'FIELD', entity: a, ownerId: 'b' } },
    { node: { rowType: 'FIELD', entity: b, ownerId: 'a' } },
    { node: { rowType: 'LINK', fromId: 'a', toId: 'b', edgeId: 'overlap' } },
  ] }, { projection: true });
  expect(model.edges).toEqual([{ id: 'overlap', from: { node: 'b', field: 'a' }, to: { node: 'a', field: 'b' } }]);
});

/** One answer as a template asks it: boxes with their rows, the rows' own links, and the links at the section's level. */
const data = {
  boxes: [
    {
      node: service('a', 'Alpha'),
      rows: { edges: [
        { node: port('a1', 'http'), marks: ['required'], to: { edges: [{ edgeId: 'row-link', to: 'b' }] } },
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
    { edgeId: 'calls-1', from: 'a', to: 'b', label: 'calls' },
    // A second constraint between the very same ends and with the very same words: its own link, not a repeat.
    { edgeId: 'calls-2', from: 'a', to: 'b', label: 'calls' },
    // A box that links to itself: one link, drawn beside the box.
    { edgeId: 'loop', from: 'b', to: 'b' },
    { edgeId: 'through-row', from: 'a1', to: 'b1' },
    { edgeId: 'to-row', from: 'a', to: 'b2' },
    // An end the answer does not hold: counted under the picture.
    { edgeId: 'dangling', from: 'gone', to: 'a' },
    // The same link answered twice — under both of its ends, say — is one link.
    { edgeId: 'calls-1', from: 'a', to: 'b', label: 'calls' },
  ],
};

const params = {
  nodesPath: 'boxes',
  nodePath: 'node',
  fieldsPath: 'rows.edges',
  fieldPath: 'node',
  fieldMarksPath: 'marks',
  fieldEdgesPath: 'to.edges',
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
      { id: 'calls-1', from: { node: 'a' }, to: { node: 'b' }, label: 'calls' },
      { id: 'calls-2', from: { node: 'a' }, to: { node: 'b' }, label: 'calls' },
      { id: 'loop', from: { node: 'b' }, to: { node: 'b' } },
      { id: 'through-row', from: { node: 'a', field: 'a1' }, to: { node: 'b', field: 'b1' } },
      { id: 'to-row', from: { node: 'a' }, to: { node: 'b', field: 'b2' } },
      // The row's own link: its source is the row it was listed under, its end the box the row names.
      { id: 'row-link', from: { node: 'a', field: 'a1' }, to: { node: 'b' } },
    ]);
  });

  test('two links between the same ends are two links, and the same link twice is one', () => {
    const model = relationsOf(data, params);
    expect(model.edges.filter((edge) => edge.label === 'calls').map((edge) => edge.id)).toEqual(['calls-1', 'calls-2']);
    // A link answered twice under its two ends is still one arrow, because the answer names the edge.
    const twice = relationsOf({ ...data, links: [...data.links, { edgeId: 'to-row', from: 'b2', to: 'a' }] }, params);
    expect(twice.edges.filter((edge) => edge.id === 'to-row')).toHaveLength(1);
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

  test('an answer that names no edge is told apart by what it shows', () => {
    const anonymous = {
      boxes: [{ id: 'one', kind: 'demo.service', label: 'One', rows: [] }],
      links: [{ from: 'one', to: 'one', label: 'same' }, { from: 'one', to: 'one', label: 'same' }, { from: 'one', to: 'one', label: 'other' }],
    };
    const model = relationsOf(anonymous, { nodesPath: 'boxes', edgesPath: 'links' });
    expect(model.edges).toEqual([
      { from: { node: 'one' }, to: { node: 'one' }, label: 'same' },
      { from: { node: 'one' }, to: { node: 'one' }, label: 'other' },
    ]);
  });

  test('an answer holding no list of boxes is an empty picture, and no error', () => {
    expect(relationsOf({ boxes: null }, params)).toEqual({ nodes: [], edges: [], missing: { rows: 0, edges: 0, pages: 0 } });
    expect(relationsOf(null, params)).toEqual({ nodes: [], edges: [], missing: { rows: 0, edges: 0, pages: 0 } });
  });

  test('a list the question cut short is counted, not shown as the whole one', () => {
    const cut = {
      boxes: { edges: [{ node: service('a', 'Alpha'), rows: { edges: [] } }], pageInfo: { hasNextPage: false } },
      links: { edges: [{ edgeId: 'loop', from: 'a', to: 'a' }], pageInfo: { hasNextPage: true } },
    };
    const model = relationsOf(cut, { nodesPath: 'boxes.edges', nodePath: 'node', edgesPath: 'links.edges' });
    expect(model.nodes.map((node) => node.id)).toEqual(['a']);
    expect(model.missing.pages).toBe(1);
    // The page info the template does not ask for is no cut: the block does not guess one.
    expect(relationsOf(cut, { nodesPath: 'boxes.edges', nodePath: 'node', edgesPath: 'links.edges', morePath: '' }).missing.pages).toBe(0);
  });
});
