/**
 * The entity-relations geometry (madarch-47vw.18): the box a set of rows takes, the port a link leaves from, the arcs the
 * picture is drawn as, what the fit must hold and the way the arrow keys walk the picture. Everything here is arithmetic
 * on boxes, so it holds whatever places them; the place itself is the layout library's, proven where the library loads
 * (the browser pass of madarch-47vw.19). The section's own cases hand in a layout for that reason.
 */
import { describe, expect, test } from 'bun:test';
import type { RelationEdge, RelationModel } from './entity-relations-model.js';
import { HEADER_H, labelGround, neighbourOf, NODE_MAX_W, NODE_MIN_W, pictureOf, portY, portsOf, ROW_H, sizeOf, type PlacedBox, type RelationLayout } from './entity-relations-layout.js';

const model: RelationModel = {
  nodes: [
    { id: 'a', kind: 'demo.service', label: 'Alpha', fields: [
      { id: 'a1', kind: 'demo.port', label: 'http', marks: ['required'] },
      { id: 'a2', kind: 'demo.port', label: 'events', marks: [] },
    ] },
    { id: 'b', kind: 'demo.service', label: 'Beta', fields: [{ id: 'b1', kind: 'demo.port', label: 'grpc', marks: [] }] },
    { id: 'c', kind: 'demo.service', label: 'Gamma', fields: [] },
  ],
  edges: [
    { id: 'calls', from: { node: 'a', field: 'a1' }, to: { node: 'b', field: 'b1' }, label: 'calls' },
    { id: 'loop', from: { node: 'b', field: 'b1' }, to: { node: 'b', field: 'b1' } },
    { id: 'cycle', from: { node: 'b' }, to: { node: 'c' } },
  ],
  missing: { rows: 0, edges: 0, pages: 0 },
};

const boxes = new Map<string, PlacedBox>([
  ['a', { id: 'a', x: 0, y: 0, width: 160, height: 80 }],
  ['b', { id: 'b', x: 240, y: 0, width: 160, height: 60 }],
  ['c', { id: 'c', x: 240, y: 140, width: 140, height: 30 }],
]);
const layout: RelationLayout = { boxes, width: 400, height: 170, ports: portsOf(model) };
const nodes = new Map(model.nodes.map((node) => [node.id, node]));

const withEdges = (...edges: RelationEdge[]): RelationModel => ({ ...model, edges });

describe('the entity-relations geometry', () => {
  test('a box takes the height of its title and its rows, and a width inside the bounds', () => {
    const [a, b, c] = model.nodes.map(sizeOf);
    expect(a!.height).toBe(HEADER_H + 2 * ROW_H + 4);
    expect(b!.height).toBe(HEADER_H + ROW_H + 4);
    expect(c!.height).toBe(HEADER_H + 4);
    for (const size of [a!, b!, c!]) {
      expect(size.width).toBeGreaterThanOrEqual(NODE_MIN_W);
      expect(size.width).toBeLessThanOrEqual(NODE_MAX_W);
    }
    // A longer row asks for more width than a short one, up to the bound.
    const wide = sizeOf({ id: 'w', kind: 'demo.service', label: 'W', fields: [{ id: 'w1', kind: 'demo.port', label: 'x'.repeat(400), marks: ['required', 'unique'] }] });
    expect(wide.width).toBe(NODE_MAX_W);
  });

  test('a link leaves the box beside the row it names, and its own port is read once for the whole picture', () => {
    expect(portY(boxes.get('a')!, nodes.get('a')!, 'a2', layout.ports)).toBe(HEADER_H + ROW_H + ROW_H / 2);
    expect(portY(boxes.get('a')!, nodes.get('a')!, undefined, layout.ports)).toBe(40);
    // A row of another box is no port of this one: it falls back to the middle rather than to a guessed row.
    expect(portY(boxes.get('a')!, nodes.get('a')!, 'b1', layout.ports)).toBe(40);
  });

  test('the picture holds the loop beside a box and the words under a link, not only the boxes', () => {
    const picture = pictureOf(model, layout, nodes);
    const outward = picture.edges[0]!;
    expect(outward.d.startsWith('M160.0,35.0 ')).toBe(true);
    expect(outward.d.endsWith('240.0,35.0')).toBe(true);
    expect(outward.label).toBeDefined();
    // A box's link to itself returns to the very row it left, never to the row below it.
    const loop = picture.edges[1]!;
    expect(loop.self).toBe(true);
    expect(loop.d.startsWith('M400.0,35.0 ')).toBe(true);
    expect(loop.d.endsWith('400.0,35.0')).toBe(true);
    // The words under a link are inside what the fit shows too, and the loop's arc reaches beyond the last box.
    const ground = labelGround('calls', outward.label!);
    expect(picture.width).toBeGreaterThan(ground.x + ground.width);
    expect(picture.height).toBeGreaterThan(ground.y + ground.height);
    expect(picture.width).toBeGreaterThan(400 + 40);
    expect(picture.width).toBeGreaterThanOrEqual(layout.width);
    expect(picture.height).toBeGreaterThanOrEqual(layout.height);
    // A link whose end the layout holds no box for is not drawn, and the picture still holds the boxes it has.
    const partial = pictureOf(withEdges({ id: 'gone', from: { node: 'a' }, to: { node: 'gone' } }), layout, nodes);
    expect(partial.edges[0]).toBeUndefined();
    expect(partial.width).toBeGreaterThanOrEqual(layout.width);
  });

  test('two links between the same ends are two arcs with their own words', () => {
    const both = withEdges(
      { id: 'there', from: { node: 'a', field: 'a1' }, to: { node: 'b', field: 'b1' }, label: 'fk' },
      { id: 'back', from: { node: 'b', field: 'b1' }, to: { node: 'a', field: 'a1' }, label: 'fk' },
    );
    const picture = pictureOf(both, layout, nodes);
    const [there, back] = [picture.edges[0]!, picture.edges[1]!];
    expect(there.d).not.toBe(back.d);
    // The two are drawn apart, so their words never stand in one place.
    expect(`${String(there.label!.x)},${String(there.label!.y)}`).not.toBe(`${String(back.label!.x)},${String(back.label!.y)}`);
    // Two loops out of the same row are drawn apart as well: the second reaches further beside the box.
    const loops = withEdges(
      { id: 'one', from: { node: 'b', field: 'b1' }, to: { node: 'b', field: 'b1' } },
      { id: 'two', from: { node: 'b', field: 'b1' }, to: { node: 'b', field: 'b1' } },
    );
    const apart = pictureOf(loops, layout, nodes);
    expect(apart.edges[0]!.d).not.toBe(apart.edges[1]!.d);
  });

  test('the arrow keys walk to the nearest box that way, and the same picture always walks the same way', () => {
    const walking = new Map<string, PlacedBox>([
      ['a', { id: 'a', x: 0, y: 0, width: 100, height: 40 }],
      ['b', { id: 'b', x: 300, y: 0, width: 100, height: 40 }],
      ['c', { id: 'c', x: 300, y: 200, width: 100, height: 40 }],
      ['d', { id: 'd', x: 900, y: 0, width: 100, height: 40 }],
    ]);
    expect(neighbourOf(walking, 'a', 'right')).toBe('b');
    expect(neighbourOf(walking, 'b', 'right')).toBe('d');
    expect(neighbourOf(walking, 'b', 'down')).toBe('c');
    expect(neighbourOf(walking, 'd', 'left')).toBe('b');
    expect(neighbourOf(walking, 'a', 'left')).toBeUndefined();
    expect(neighbourOf(walking, 'a', 'up')).toBeUndefined();
    expect(neighbourOf(walking, 'gone', 'right')).toBeUndefined();
  });
});
