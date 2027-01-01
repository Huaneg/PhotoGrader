import { PhotoItem, FilterState, SortState } from './types';

export function matchesQuick(item: PhotoItem, quick: string | null): boolean {
  switch (quick) {
    case 'picks': return item.f === 1;
    case 'rejected': return item.f === -1;
    case 'unculled': return item.f === 0 && item.r === 0;
    case 'duplicates': return (item.dc ?? 0) > 1;
    default: return true;
  }
}

export function isUnderFolder(dir: string, folder: string | null): boolean {
  if (folder === null) return true;
  if (folder === '.') return dir === '';
  return dir === folder || dir.startsWith(folder + '/');
}

export function sortView(view: number[], items: PhotoItem[], sort: SortState): number[] {
  const { key, desc } = sort;
  if (key === 'default') return [...view].sort((a, b) => a - b);

  const dir = desc ? -1 : 1;

  return [...view].sort((a, b) => {
    const x = items[a];
    const y = items[b];

    let cmp: number;
    if (key === 'name') {
      cmp = x.n.localeCompare(y.n, 'zh-Hans-CN');
    } else if (key === 'time') {
      cmp = x.t - y.t;
    } else {
      cmp = x.s - y.s;
    }

    if (cmp === 0) cmp = x.n.localeCompare(y.n, 'zh-Hans-CN');
    return cmp * dir;
  });
}

export function computeFilteredView(
  items: PhotoItem[],
  filter: FilterState,
  sort: SortState
): number[] {
  const needle = filter.search.trim().toLowerCase();
  const view: number[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];

    if (item.archived || item.deleted) continue;
    if (filter.quick && !matchesQuick(item, filter.quick)) continue;
    if (filter.minStar !== null && item.r !== filter.minStar) continue;
    if (filter.label !== 0 && item.l !== filter.label) continue;
    if (filter.flag !== null && item.f !== filter.flag) continue;
    if (filter.folder !== null && !isUnderFolder(item.d, filter.folder)) continue;
    if (needle && item.n.toLowerCase().indexOf(needle) === -1) continue;

    view.push(i);
  }

  return sortView(view, items, sort);
}

export function folderStats(items: PhotoItem[]): [string, number][] {
  const map = new Map<string, number>();
  for (const item of items) {
    if (item.archived || item.deleted) continue;
    const key = item.d === '' ? '.' : item.d;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans-CN'));
}

export function buildFolderTree(stats: [string, number][]): Map<string | null, string[]> {
  const names = new Set(stats.map(([name]) => name));
  const childOf = new Map<string | null, string[]>();

  const push = (parent: string | null, child: string) => {
    if (!childOf.has(parent)) childOf.set(parent, []);
    const list = childOf.get(parent)!;
    if (!list.includes(child)) list.push(child);
  };

  for (const [name] of stats) {
    if (name === '.') continue;

    const parts = name.split('/');

    let parent: string | null = null;
    for (let i = 1; i < parts.length; i++) {
      const segment = parts.slice(0, i).join('/');
      push(parent, segment);
      parent = segment;
    }
    push(parent, name);
  }

  if (names.has('.')) {
    childOf.set(null, ['.', ...(childOf.get(null) || [])]);
  }

  const byName = (a: string, b: string) => a.localeCompare(b, 'zh-Hans-CN');
  for (const kids of childOf.values()) kids.sort(byName);

  return childOf;
}
