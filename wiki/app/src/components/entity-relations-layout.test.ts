/**
 * The entity-relations geometry (madarch-47vw.18): the box a set of rows takes, the place ELK gives it, the port a link
 * leaves from and the way the arrow keys walk the picture. ELK is the real one — the app carries it as a lazily loaded
 * chunk — so the case also proves the layout is the library's and not a fixture's.
 */
import { describe, expect, test } from 'bun:test';
import type { RelationModel } from './entity-relations-model.js';
import { curveOf, HEADER_H, labelAt, layoutRelations, neighbourOf, NODE_MAX_W, NODE_MIN_W, portY, ROW_H, sizeOf, type PlacedBox, type RelationLayout } from './entity-relations-layout.js';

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
    { from: { node: 'a', field: 'a1' }, to: { node: 'b', field: 'b1' }, label: 'calls' },
    { from: { node: 'b' }, to: { node: 'b' } },
    { from: { node: 'b' }, to: { node: 'c' } },
  ],
  missing: { rows: 0, edges: 0, pages: 0 },
};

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

  test('the layered layout places a chain in the order its links run', async () => {
    const layout = await layoutRelations(model);
    expect([...layout.boxes.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect(layout.boxes.get('a')!.x).toBeLessThan(layout.boxes.get('b')!.x);
    expect(layout.boxes.get('b')!.x).toBeLessThan(layout.boxes.get('c')!.x);
    // The extent covers every box: no box stands outside the picture the frame fits.
    for (const box of layout.boxes.values()) {
      expect(box.x + box.width).toBeLessThanOrEqual(layout.width);
      expect(box.y + box.height).toBeLessThanOrEqual(layout.height);
    }
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });

  test('a link leaves the box beside the row it names, and one box’s link loops beside it', () => {
    const boxes = new Map<string, PlacedBox>([
      ['a', { id: 'a', x: 0, y: 0, width: 160, height: 80 }],
      ['b', { id: 'b', x: 240, y: 0, width: 160, height: 60 }],
    ]);
    const layout: RelationLayout = { boxes, width: 400, height: 80 };
    const nodes = new Map(model.nodes.map((node) => [node.id, node]));
    expect(portY(boxes.get('a')!, nodes.get('a')!, 'a2')).toBe(HEADER_H + ROW_H + ROW_H / 2);
    expect(portY(boxes.get('a')!, nodes.get('a')!, undefined)).toBe(40);
    const outward = curveOf({ from: { node: 'a', field: 'a1' }, to: { node: 'b', field: 'b1' } }, layout, nodes)!;
    expect(outward.startsWith('M160.0,35.0 ')).toBe(true);
    expect(outward.endsWith('240.0,35.0')).toBe(true);
    const self = curveOf({ from: { node: 'b', field: 'b1' }, to: { node: 'b', field: 'b1' } }, layout, nodes)!;
    expect(self.startsWith('M400.0,35.0 ')).toBe(true);
    expect(self.endsWith('400.0,53.0')).toBe(true);
    expect(curveOf({ from: { node: 'a' }, to: { node: 'gone' } }, layout, nodes)).toBeUndefined();
    expect(labelAt({ from: { node: 'a' }, to: { node: 'b' }, label: 'calls' }, layout, nodes)).toEqual({ x: 200, y: 35 });
  });

  test('the arrow keys walk to the nearest box that way, and the same picture always walks the same way', () => {
    const boxes = new Map<string, PlacedBox>([
      ['a', { id: 'a', x: 0, y: 0, width: 100, height: 40 }],
      ['b', { id: 'b', x: 300, y: 0, width: 100, height: 40 }],
      ['c', { id: 'c', x: 300, y: 200, width: 100, height: 40 }],
      ['d', { id: 'd', x: 900, y: 0, width: 100, height: 40 }],
    ]);
    expect(neighbourOf(boxes, 'a', 'right')).toBe('b');
    expect(neighbourOf(boxes, 'b', 'right')).toBe('d');
    expect(neighbourOf(boxes, 'b', 'down')).toBe('c');
    expect(neighbourOf(boxes, 'd', 'left')).toBe('b');
    expect(neighbourOf(boxes, 'a', 'left')).toBeUndefined();
    expect(neighbourOf(boxes, 'a', 'up')).toBeUndefined();
    expect(neighbourOf(boxes, 'gone', 'right')).toBeUndefined();
  });
});
