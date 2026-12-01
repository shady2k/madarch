import type { DiagramNeighbourhood } from '../../src/graph/graphql-read.js';

const entity = (uid: string, kind: string, label: string): never => ({ nodeId: uid, uid, kind, key: { path: label }, typeName: 'X', lang: 'ru' } as never);

/** The folder, its parent and two groups above the fold: what the read answers for a folder of 1 324 children. */
export function folderHood(): DiagramNeighbourhood {
  const root = entity('1', 'code.directory', 'catalog');
  const parent = entity('2', 'code.directory', 'catalog');
  return {
    entity: root,
    nodes: new Map([['1', root], ['2', parent]]),
    links: [],
    labels: new Map([['1', 'catalog'], ['2', 'catalog']]),
    groups: [
      { relation: 'code.contains', label: 'содержится в', side: 'in', kind: 'code.directory', total: 1, nodes: ['2'] },
      { relation: 'code.contains', label: 'содержит', side: 'out', kind: 'code.directory', total: 34, nodes: [] },
      { relation: 'code.contains', label: 'содержит', side: 'out', kind: 'code.file', total: 1290, nodes: [] },
    ],
    kindWords: new Map([['code.directory', 'Папки'], ['code.file', 'Файлы']]),
    kindPages: new Map([['code.file', '/e/catalogue/x'], ['code.directory', '/e/catalogue/y']]),
    truncated: true,
  };
}

