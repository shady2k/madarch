import { byCodePoint } from '../model/order.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import type { DevelopmentRequest } from './door-contract.js';
import type { DevelopmentLink, DevelopmentNode, ReadContext } from './graphql-read.js';
import { GraphRefusal } from './validation.js';

const roles = ['file', 'directory', 'module', 'component'] as const;
type Role = typeof roles[number];
type Side = 'from' | 'to';
type Phase = 'root' | 'up' | 'down' | 'dependency';
type Reason = 'nodes' | 'depth';

interface Route {
  readonly edge: string;
  readonly side: Side;
  readonly sources: readonly string[];
  readonly kinds: readonly string[];
}

interface Visit {
  readonly node: DevelopmentNode;
  readonly phase: Phase;
  readonly depth: number;
  readonly previous?: Visit;
  readonly link?: DevelopmentLink;
}

const opposite = (side: Side): Side => side === 'from' ? 'to' : 'from';
const inverse = ({ edge, side, sources, kinds }: Route): Route => ({ edge, side: opposite(side), sources: kinds, kinds: sources });
const byNode = (left: DevelopmentNode, right: DevelopmentNode) => byCodePoint(left.kind, right.kind) || byCodePoint(left.uid, right.uid);
const includesKind = (kinds: readonly string[], kind: string) => kinds.includes(kind) || kinds.includes('any');
const visitKey = (node: DevelopmentNode, phase: Phase) => `${node.uid}/${phase}`;

const ownership: readonly { role: Role; slot: string; targets: readonly Role[] }[] = [
  { role: 'file', slot: 'parent', targets: ['file', 'directory'] },
  { role: 'directory', slot: 'parent', targets: ['directory'] },
  { role: 'directory', slot: 'module', targets: ['module'] },
  { role: 'module', slot: 'parent', targets: ['module'] },
  { role: 'module', slot: 'component', targets: ['component'] },
  { role: 'component', slot: 'parent', targets: ['component'] },
];

function missingDeclaration(path: string): never {
  throw new GraphRefusal(path, 'a published development binding', null, 'CONTRACT_CONFLICT');
}

function requireRoute(route: Route | undefined, role: Role, slot: string): void {
  const path = `/semantic-bindings/development.${role}/edges/${slot}`;
  if (route === undefined) return missingDeclaration(path);
  if (route.kinds.length === 0) {
    throw new GraphRefusal(path, 'an edge with a compatible far endpoint kind', route.edge, 'CONTRACT_CONFLICT');
  }
}

function routesOf(manifest: KindsManifest, read: ReadContext, tool: 'owner' | 'impact' | 'dependencies') {
  const bindings = new Map(roles.map(role => [role, manifest.semanticBindings?.get(`development.${role}`)]));
  const kinds = new Map([...bindings].flatMap(([role, binding]) => binding === undefined ? [] : [[role, binding.kind] as const]));
  const edges = new Map(read.published.edges.map(edge => [edge.name, edge]));
  const declared = read.published.kinds.map(kind => kind.name);
  const makeRoute = (role: Role, slot: string, targets?: readonly Role[]): Route | undefined => {
    const binding = bindings.get(role);
    const edge = binding?.edges?.[slot];
    if (binding === undefined || edge === undefined) return undefined;
    const contract = edges.get(edge.kind);
    const path = `/semantic-bindings/development.${role}/edges/${slot}`;
    if (contract === undefined) return missingDeclaration(path);
    const ends = contract[opposite(edge.direction)];
    const candidates = targets === undefined ? declared : targets.flatMap(target => kinds.has(target) ? [kinds.get(target)!] : []);
    return { edge: edge.kind, side: edge.direction, sources: [binding.kind], kinds: candidates.filter(kind => includesKind(ends, kind)) };
  };
  const up = tool === 'dependencies' ? [] : ownership.flatMap(({ role, slot, targets }) => {
    const route = makeRoute(role, slot, targets);
    const ownerRequires = tool === 'owner' && role !== 'component';
    const impactRequires = tool === 'impact' && kinds.has(role) && targets.some(target => kinds.has(target));
    if (ownerRequires || impactRequires) requireRoute(route, role, slot);
    return route === undefined || route.kinds.length === 0 ? [] : [route];
  });
  const dependencies = tool === 'owner' ? [] : roles.flatMap(role => {
    const route = makeRoute(role, 'dependency');
    if (tool === 'impact' && kinds.has(role) && (role === 'file' || role === 'module')) requireRoute(route, role, 'dependency');
    return route === undefined || route.kinds.length === 0 ? [] : [route];
  });
  return { kinds, up, down: up.map(inverse), dependencies, dependants: dependencies.map(inverse) };
}

export async function readDevelopment(read: ReadContext, manifest: KindsManifest, revision: string, request: DevelopmentRequest) {
  if (request.contractVersion !== revision) {
    throw new GraphRefusal('/contractVersion', revision, request.contractVersion, 'CONTRACT_CONFLICT');
  }
  const { limit } = request;
  const reasons = new Set<Reason>();
  const summary = (depth: number | null) => ({
    contractVersion: revision, cap: { nodes: limit, depth }, truncated: reasons.size !== 0,
    reasons: (['nodes', 'depth'] as const).filter(reason => reasons.has(reason)),
  });
  if (request.tool === 'search') {
    const matches = await read.developmentMatches(request.text, request.kinds, limit + 1);
    if (matches.length > limit) reasons.add('nodes');
    const kept = matches.slice(0, limit);
    const proof = await read.developmentProof(kept.map(hit => hit.node), [], kept);
    return { ...summary(null), hits: kept.map((hit, index) => ({ entity: proof.nodes[index]!, match: hit.match })) };
  }

  const subject = await read.developmentSubject(request.entity);
  if (subject === undefined) throw new GraphRefusal('/entity', 'active entity UUID', request.entity, 'TARGET_MISSING');
  if (request.tool === 'owner') {
    const fileKind = manifest.semanticBindings?.get('development.file')?.kind;
    if (fileKind === undefined) return missingDeclaration('/semantic-bindings/development.file');
    if (subject.kind !== fileKind) throw new GraphRefusal('/entity', fileKind, subject.kind, 'END_KIND_INVALID');
  }
  const routes = routesOf(manifest, read, request.tool);
  if (request.tool === 'impact') {
    if (routes.kinds.size === 0) return missingDeclaration('/semantic-bindings/development');
    if (![...routes.kinds.values()].includes(subject.kind)) {
      throw new GraphRefusal('/entity', [...routes.kinds.values()].join(', '), subject.kind, 'END_KIND_INVALID');
    }
  }
  const dependencyRoutes = request.tool === 'dependencies' && request.direction === 'out' ? routes.dependencies : routes.dependants;
  if (request.tool === 'dependencies' && !dependencyRoutes.some(route => includesKind(route.sources, subject.kind))) {
    return missingDeclaration(`/semantic-bindings/development/${subject.kind}/dependency/${request.direction}`);
  }
  if (request.tool === 'impact' && routes.dependencies.length === 0) {
    return missingDeclaration('/semantic-bindings/development/dependency');
  }
  const moves: readonly { phase: Phase; routes: readonly Route[]; after: readonly Phase[] }[] =
    request.tool === 'owner' ? [{ phase: 'up', routes: routes.up, after: ['root', 'up'] }]
      : request.tool === 'dependencies' ? [{ phase: 'dependency', routes: dependencyRoutes, after: ['root', 'dependency'] }]
        : [
          { phase: 'up', routes: routes.up, after: ['root', 'up'] },
          { phase: 'down', routes: routes.down, after: ['root', 'down'] },
          { phase: 'dependency', routes: dependencyRoutes, after: ['root', 'up', 'down', 'dependency'] },
        ];
  const all = new Map<string, Visit>();
  const visited = new Set<string>();
  const items = new Map<string, Visit>();
  const owners = { modules: [] as string[], components: [] as string[] };
  const closest = new Map<string, number>();
  const root: Visit = { node: subject, phase: 'root', depth: 0 };
  const depth = request.tool === 'owner' ? limit : request.depth;
  let frontier = [root];
  for (let nextDepth = 1; frontier.length > 0; nextDepth++) {
    const expansions = frontier.flatMap(previous => moves.filter(move => move.after.includes(previous.phase)).flatMap(move =>
      move.routes.filter(route => includesKind(route.sources, previous.node.kind)).map(route =>
        ({ previous, phase: move.phase, step: { near: previous.node.id, edge: route.edge, side: route.side, kinds: route.kinds, phase: move.phase } }))));
    const adjacent = await read.developmentAdjacency(
      expansions.map(expansion => expansion.step), subject.id, [...all.values()].map(visit => visit.node.id), limit - all.size,
    );
    const candidates = [...adjacent].sort((left, right) => byNode(left.node, right.node) ||
      byCodePoint(left.link.kind, right.link.kind) || byCodePoint(left.link.uid, right.link.uid) || left.step - right.step);
    frontier = [];
    for (const { node, link, step } of candidates) {
      const { previous, phase } = expansions[step]!;
      const key = visitKey(node, phase);
      if (node.uid === subject.uid || visited.has(key)) continue;
      const role = request.tool !== 'owner' ? undefined
        : node.kind === routes.kinds.get('module') ? 'modules'
          : node.kind === routes.kinds.get('component') ? 'components' : undefined;
      // Once the closest components are known, no ownership path can yield a closer owner from a component.
      if (role === 'components' && (closest.get(role) ?? nextDepth) < nextDepth) continue;
      const newNode = !all.has(node.uid);
      if (nextDepth > depth) {
        if (newNode) reasons.add('depth');
        continue;
      }
      if (newNode && all.size === limit) {
        reasons.add('nodes');
        continue;
      }
      const visit = { node, link, previous, phase, depth: nextDepth };
      visited.add(key);
      if (newNode) all.set(node.uid, visit);
      if (phase === 'dependency' && !items.has(node.uid)) items.set(node.uid, visit);
      if (role !== undefined && (closest.get(role) ?? nextDepth) === nextDepth) {
        closest.set(role, nextDepth);
        owners[role].push(node.uid);
        items.set(node.uid, visit);
      }
      if (role !== 'components') frontier.push(visit);
    }
    if (owners.modules.length > 0 && owners.components.length > 0) break;
  }

  const links = new Map<string, { link: DevelopmentLink; depth: number }>();
  for (const result of [...all.values(), ...items.values()]) {
    for (let step: Visit | undefined = result; step?.link !== undefined; step = step.previous) {
      if ((links.get(step.link.uid)?.depth ?? Infinity) > step.depth) links.set(step.link.uid, { link: step.link, depth: step.depth });
    }
  }
  const ordered = [...all.values()].sort((left, right) => left.depth - right.depth || byNode(left.node, right.node));
  const orderedLinks = [...links.values()].sort((left, right) => left.depth - right.depth || byNode(left.link, right.link));
  const proof = await read.developmentProof([subject, ...ordered.map(visit => visit.node)], orderedLinks.map(row => row.link));
  return {
    ...summary(depth), subject: proof.nodes[0]!,
    items: [...items.values()].sort((left, right) => left.depth - right.depth || byNode(left.node, right.node))
      .map(visit => ({ uid: visit.node.uid, depth: visit.depth })),
    nodes: proof.nodes.slice(1), links: proof.links,
    ...(request.tool === 'owner' ? { owners } : {}),
  };
}
