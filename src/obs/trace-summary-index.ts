/** Bounds are fixed per page; adding a span never copies the slot or interval arenas. */
const PAGE_SHIFT = 14;
const PAGE_SIZE = 1 << PAGE_SHIFT;
const PAGE_MASK = PAGE_SIZE - 1;

class SlotPage {
  private readonly buffer = new ArrayBuffer(37 * PAGE_SIZE);
  readonly duration = new Float64Array(this.buffer, 0, PAGE_SIZE);
  readonly covered = new Float64Array(this.buffer, 8 * PAGE_SIZE, PAGE_SIZE);
  readonly name = new Uint32Array(this.buffer, 16 * PAGE_SIZE, PAGE_SIZE);
  readonly group = new Int32Array(this.buffer, 20 * PAGE_SIZE, PAGE_SIZE);
  readonly intervals = new Uint32Array(this.buffer, 24 * PAGE_SIZE, PAGE_SIZE);
  readonly high = new Uint32Array(this.buffer, 28 * PAGE_SIZE, PAGE_SIZE);
  readonly low = new Uint32Array(this.buffer, 32 * PAGE_SIZE, PAGE_SIZE);
  readonly rank = new Uint8Array(this.buffer, 36 * PAGE_SIZE, PAGE_SIZE);
}

export class TraceSlots {
  private readonly pages: SlotPage[] = [];

  page(slot: number): SlotPage {
    return this.pages[slot >>> PAGE_SHIFT]!;
  }

  at(slot: number): number {
    return slot & PAGE_MASK;
  }

  allocate(slot: number): SlotPage {
    const at = slot >>> PAGE_SHIFT;
    return this.pages[at] ?? (this.pages[at] = new SlotPage());
  }

  /** A zero link denotes an unresolved root; negative links denote resolved destinations. */
  find(slot: number): number {
    let root = slot;
    let link = this.page(root).group[this.at(root)]!;
    while (link > 0) {
      root = link;
      link = this.page(root).group[this.at(root)]!;
    }
    const destination = link === 0 ? root : link;
    while (slot !== root) {
      const group = this.page(slot).group;
      const at = this.at(slot);
      const next = group[at]!;
      group[at] = destination;
      slot = next;
    }
    return destination;
  }

  link(slot: number, destination: number): void {
    this.page(slot).group[this.at(slot)] = destination;
  }

  /** Union by rank, independent of which root owns the larger aggregate map. */
  union(left: number, right: number): number {
    const leftRank = this.page(left).rank;
    const rightRank = this.page(right).rank;
    const i = this.at(left);
    const j = this.at(right);
    if (leftRank[i]! < rightRank[j]!) {
      this.link(left, right);
      return right;
    }
    if (leftRank[i] === rightRank[j]) leftRank[i]! += 1;
    this.link(right, left);
    return left;
  }
}

function hash(high: number, low: number): number {
  const pair = Math.imul(high, 0x9e3779b1) ^ low;
  const mixed = Math.imul(pair ^ (pair >>> 16), 0x85ebca6b);
  return (mixed ^ (mixed >>> 13)) >>> 0;
}

function isOtlpId(id: string): boolean {
  if (id.length !== 16) return false;
  for (let at = 0; at < 16; at += 1) {
    const digit = id.charCodeAt(at);
    if (!(digit >= 48 && digit <= 57) && !(digit >= 97 && digit <= 102)) return false;
  }
  return true;
}

const SHARDS = 256;

/** Exact map: sharded open addressing stores only slot numbers, with full keys in the slots. */
export class TraceIds {
  private readonly shards: ({ cells: Uint32Array; used: number } | undefined)[] = Array.from({ length: SHARDS });
  private readonly other = new Map<string, number>();
  private count = 0;

  constructor(private readonly slots: TraceSlots) {}

  slot(id: string): number {
    // Canonical OTLP ids are lowercase. Keep other spellings exact as well.
    if (!isOtlpId(id)) {
      const known = this.other.get(id);
      if (known !== undefined) return known;
      const slot = ++this.count;
      this.slots.allocate(slot);
      this.other.set(id, slot);
      return slot;
    }
    const high = Number.parseInt(id.slice(0, 8), 16);
    const low = Number.parseInt(id.slice(8), 16);
    const key = hash(high, low);
    const shardId = key >>> 24;
    const shard = this.shards[shardId] ?? (this.shards[shardId] = { cells: new Uint32Array(16), used: 0 });
    const mask = shard.cells.length - 1;
    let index = key & mask;
    let slot: number;
    while ((slot = shard.cells[index]!) !== 0) {
      const page = this.slots.page(slot);
      const at = this.slots.at(slot);
      if (page.high[at] === high && page.low[at] === low) return slot;
      index = (index + 1) & mask;
    }
    slot = ++this.count;
    const page = this.slots.allocate(slot);
    const at = this.slots.at(slot);
    page.high[at] = high;
    page.low[at] = low;
    shard.cells[index] = slot;
    shard.used += 1;
    if (shard.used * 4 >= shard.cells.length * 3) {
      const cells = new Uint32Array(shard.cells.length * 2);
      const mask = cells.length - 1;
      for (const old of shard.cells) {
        if (old === 0) continue;
        const page = this.slots.page(old);
        const at = this.slots.at(old);
        let index = hash(page.high[at]!, page.low[at]!) & mask;
        while (cells[index] !== 0) index = (index + 1) & mask;
        cells[index] = old;
      }
      shard.cells = cells;
    }
    return slot;
  }
}

class IntervalPage {
  private readonly buffer = new ArrayBuffer(25 * PAGE_SIZE);
  readonly start = new Float64Array(this.buffer, 0, PAGE_SIZE);
  readonly end = new Float64Array(this.buffer, 8 * PAGE_SIZE, PAGE_SIZE);
  readonly left = new Uint32Array(this.buffer, 16 * PAGE_SIZE, PAGE_SIZE);
  readonly right = new Uint32Array(this.buffer, 20 * PAGE_SIZE, PAGE_SIZE);
  readonly height = new Uint8Array(this.buffer, 24 * PAGE_SIZE, PAGE_SIZE);
}

/** Disjoint child intervals per parent, in AVL trees sharing a paged pool and free list. */
export class ChildIntervals {
  private readonly pages: IntervalPage[] = [];
  private last = 0;
  private free = 0;

  private page(node: number): IntervalPage { return this.pages[node >>> PAGE_SHIFT]!; }
  private start(node: number): number { return this.page(node).start[node & PAGE_MASK]!; }
  private end(node: number): number { return this.page(node).end[node & PAGE_MASK]!; }
  private left(node: number): number { return this.page(node).left[node & PAGE_MASK]!; }
  private right(node: number): number { return this.page(node).right[node & PAGE_MASK]!; }
  private height(node: number): number { return node === 0 ? 0 : this.page(node).height[node & PAGE_MASK]!; }
  private setLeft(node: number, child: number): void { this.page(node).left[node & PAGE_MASK] = child; }
  private setRight(node: number, child: number): void { this.page(node).right[node & PAGE_MASK] = child; }
  private updateHeight(node: number): void {
    this.page(node).height[node & PAGE_MASK] = 1 + Math.max(this.height(this.left(node)), this.height(this.right(node)));
  }

  private allocate(start: number, end: number): number {
    const node = this.free || ++this.last;
    if (this.free) this.free = this.left(node);
    const index = node >>> PAGE_SHIFT;
    const page = this.pages[index] ?? (this.pages[index] = new IntervalPage());
    const at = node & PAGE_MASK;
    page.start[at] = start;
    page.end[at] = end;
    page.left[at] = page.right[at] = 0;
    page.height[at] = 1;
    return node;
  }

  private release(node: number): void {
    this.setLeft(node, this.free);
    this.free = node;
  }

  private rotateLeft(node: number): number {
    const right = this.right(node);
    this.setRight(node, this.left(right));
    this.setLeft(right, node);
    this.updateHeight(node);
    this.updateHeight(right);
    return right;
  }

  private rotateRight(node: number): number {
    const left = this.left(node);
    this.setLeft(node, this.right(left));
    this.setRight(left, node);
    this.updateHeight(node);
    this.updateHeight(left);
    return left;
  }

  private balance(node: number): number {
    const left = this.left(node);
    const right = this.right(node);
    const skew = this.height(left) - this.height(right);
    if (skew > 1) {
      if (this.height(this.right(left)) > this.height(this.left(left))) this.setLeft(node, this.rotateLeft(left));
      return this.rotateRight(node);
    }
    if (skew < -1) {
      if (this.height(this.left(right)) > this.height(this.right(right))) this.setRight(node, this.rotateRight(right));
      return this.rotateLeft(node);
    }
    this.updateHeight(node);
    return node;
  }

  private insert(root: number, node: number, start: number): number {
    if (root === 0) return node;
    if (start < this.start(root)) this.setLeft(root, this.insert(this.left(root), node, start));
    else this.setRight(root, this.insert(this.right(root), node, start));
    return this.balance(root);
  }

  private remove(root: number, start: number): number {
    const here = this.start(root);
    if (start < here) this.setLeft(root, this.remove(this.left(root), start));
    else if (start > here) this.setRight(root, this.remove(this.right(root), start));
    else {
      const left = this.left(root);
      const right = this.right(root);
      if (left === 0 || right === 0) {
        this.release(root);
        return left || right;
      }
      let next = right;
      while (this.left(next) !== 0) next = this.left(next);
      const nextStart = this.start(next);
      const page = this.page(root);
      const at = root & PAGE_MASK;
      page.start[at] = nextStart;
      page.end[at] = this.end(next);
      this.setRight(root, this.remove(right, nextStart));
    }
    return this.balance(root);
  }

  /** Finds the first interval not strictly before start; disjointness orders ends as well as starts. */
  private neighbor(root: number, start: number): number {
    let found = 0;
    while (root !== 0) {
      if (this.end(root) < start) root = this.right(root);
      else { found = root; root = this.left(root); }
    }
    return found;
  }

  add(page: SlotPage, at: number, start: number, end: number): void {
    if (end <= start) return;
    let root = page.intervals[at]!;
    let next = this.neighbor(root, start);
    if (next !== 0 && this.start(next) <= start && this.end(next) >= end) return;
    let replaced = 0;
    while (next !== 0 && this.start(next) <= end) {
      const oldStart = this.start(next);
      const oldEnd = this.end(next);
      replaced += oldEnd - oldStart;
      start = Math.min(start, oldStart);
      end = Math.max(end, oldEnd);
      root = this.remove(root, oldStart);
      next = this.neighbor(root, start);
    }
    page.intervals[at] = this.insert(root, this.allocate(start, end), start);
    page.covered[at]! += (end - start) - replaced;
  }
}
