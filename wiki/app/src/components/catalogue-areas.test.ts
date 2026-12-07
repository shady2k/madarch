/**
 * The catalogue's tree (ALX-3097): one map answers both the list of areas and the area every kind is counted in, so the
 * numbers of the list, the numbers of an area and the «Показано X из Y» line agree on a product the size of madarch's own
 * catalogue (503 kinds, 28 areas, 106 subgroups) and on a product whose manifests name a group their neighbours do not
 * declare.
 */
import { describe, expect, test } from 'bun:test';
import { catalogueAreas, OTHER_AREA, type Area, type CatalogueIndex, type IndexGroup, type IndexKind } from './catalogue-areas.js';

const group = (name: string, parent: string | null): IndexGroup => ({ name, labels: { en: name, ru: name }, parent });

const kind = (key: string, held: string | null): IndexKind => ({
  key, one: key, many: key, definition: null, group: held, count: 0, inProduct: true, templatePolicy: 'none', entryId: null,
});

/** A product of the real catalogue's shape: 28 areas, 106 subgroups and 503 kinds spread over both. */
function realCatalogue(): CatalogueIndex {
  const groups: IndexGroup[] = [];
  const kinds: IndexKind[] = [];
  const areas = 28;
  const subgroups = 106;
  const total = 503;
  for (let area = 0; area < areas; area += 1) groups.push(group(`area${String(area)}`, null));
  for (let sub = 0; sub < subgroups; sub += 1) groups.push(group(`sub${String(sub)}`, `area${String(sub % areas)}`));
  for (let at = 0; at < total; at += 1) {
    // Two kinds of three stand in a subgroup, one in its area: both paths go through the same map.
    kinds.push(kind(`kind${String(at)}`, at % 3 === 0 ? `area${String(at % areas)}` : `sub${String(at % subgroups)}`));
  }
  return { kinds, groups };
}

/** Every kind an area lists, its own and its subgroups', so a count is the number of rows the page draws there. */
const listedIn = (area: Area): Map<string, string> => {
  const listed = new Map<string, string>();
  for (const kind of area.direct) listed.set(kind.key, area.id);
  for (const subgroup of area.subgroups) for (const kind of subgroup.kinds) listed.set(kind.key, area.id);
  return listed;
};

describe('the catalogue\'s areas', () => {
  test('every kind is counted in exactly one area, on the real catalogue\'s 503 kinds, 28 areas and 106 subgroups', () => {
    const index = realCatalogue();
    const { areas, areaOfKind } = catalogueAreas(index, 'en');
    expect(index.kinds).toHaveLength(503);
    expect(areas).toHaveLength(28);
    expect(areas.reduce((sum, one) => sum + one.subgroups.length, 0)).toBe(106);
    expect(areaOfKind.size).toBe(503);
    const listed = areas.map((one) => listedIn(one));
    // The kinds a reader sees in the areas are the kinds the page counts: no kind is lost and none stands twice.
    const shown = listed.flatMap((one) => [...one.keys()]);
    expect(shown).toHaveLength(503);
    expect(new Set(shown).size).toBe(503);
    for (const held of index.kinds) {
      const area = areaOfKind.get(held.key);
      expect(area).toBeDefined();
      expect(listed.filter((one) => one.has(held.key))).toHaveLength(1);
      expect(listed[areas.findIndex((one) => one.id === area)]?.has(held.key)).toBe(true);
    }
    // The master list's own total is the rows the content draws, never a filtered slice of them.
    expect(listed.reduce((sum, one) => sum + one.size, 0)).toBe(503);
  });

  test('a kind of no declared group and a group of an unknown parent land in the areas the page shows', () => {
    const index: CatalogueIndex = {
      groups: [group('code', null), group('docs', null), group('sub', 'docs'), group('orphan', 'missing')],
      kinds: [kind('loose', null), kind('ghost', 'nowhere'), kind('nested', 'sub'), kind('direct', 'code'), kind('stranded', 'orphan')],
    };
    const { areas, areaOfKind } = catalogueAreas(index, 'en');
    expect(areas.map((one) => one.id)).toEqual(['code', 'docs', 'orphan', OTHER_AREA]);
    expect(areaOfKind.get('loose')).toBe(OTHER_AREA);
    expect(areaOfKind.get('ghost')).toBe(OTHER_AREA);
    expect(areaOfKind.get('nested')).toBe('docs');
    expect(areaOfKind.get('direct')).toBe('code');
    // A group whose parent is not declared is an area of its own, never a subgroup of the name it points at.
    expect(areaOfKind.get('stranded')).toBe('orphan');
    const shown = new Map(areas.map((one) => [one.id, [...listedIn(one).keys()]]));
    expect(shown.get(OTHER_AREA)?.sort()).toEqual(['ghost', 'loose']);
    expect([...shown.entries()].filter(([, keys]) => keys.includes('stranded')).map(([id]) => id)).toEqual(['orphan']);
    expect(shown.has('missing')).toBe(false);
  });

  test('a nested group names its area by its labels and its smallest group stands in it', () => {
    const index: CatalogueIndex = {
      groups: [
        { name: 'code', labels: { en: 'Code', ru: 'Код' }, parent: null },
        { name: 'sub', labels: { en: 'Files', ru: 'Файлы' }, parent: 'code' },
      ],
      kinds: [kind('one', 'sub')],
    };
    const { areas, areaOfKind } = catalogueAreas(index, 'ru');
    expect(areas.map((one) => one.label)).toEqual(['Код']);
    expect(areas[0]?.subgroups.map((one) => one.label)).toEqual(['Файлы']);
    expect(areaOfKind.get('one')).toBe('code');
  });

  test('no catalogue is no area at all', () => {
    expect(catalogueAreas(null, 'en').areas).toEqual([]);
    expect(catalogueAreas(null, 'en').areaOfKind.size).toBe(0);
  });
});
