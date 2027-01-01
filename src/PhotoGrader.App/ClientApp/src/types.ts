export interface PhotoItem {
  i: number; // original index from host (0 .. total-1)
  n: string; // FileName (e.g. "DSC_0001.JPG")
  d: string; // FolderName (e.g. "" for root, or "sub/folder")
  p: string; // RelativePath (e.g. "DSC_0001.JPG" or "sub/folder/DSC_0001.JPG")
  r: number; // Rating: 0..5
  f: number; // Flag: -1 (reject), 0 (unmarked), 1 (pick)
  l: number; // Label: 0 (none), 1..5 (red, yellow, green, blue, purple)
  s: number; // Size in bytes
  t: number; // Time: Unix milliseconds
  w: number; // Width in px
  h: number; // Height in px
  m: string | null; // MD5 hash or null
  hp?: number; // private prompt block length in bytes (0/undefined = no prompt)
  dc?: number; // duplicate count
  archived?: boolean; // marked true when moved
  deleted?: boolean; // marked true when deleted
}

/** 从宿主读回的生图提示词（写入图片自身的私有数据）。 */
export interface PromptInfo {
  index: number;
  status: string; // "ok" / "Empty" / "Error" ...
  prompt?: string;
  model?: string;
  provider?: string;
  task?: string;
  created?: number; // Unix ms
  elapsedMs?: number;
  source?: string;
  bytes?: number; // 私有块字节数
  error?: string;
}

/** 导入完成后的汇总。 */
export interface ImportSummary {
  imported: number;
  skippedReferences: number;
  skippedExisting: number;
  failed: number;
  missing: number;
  tasks: number;
  outputs: number;
  scanned: number;
  elapsedMs: number;
  destination: string;
}

/** 备份包导入任务的状态，驱动导入进度面板。 */
export interface ImportJobState {
  done: boolean;
  stage: string;
  partIndex: number;
  partCount: number;
  scanned: number;
  imported: number;
  totalImages: number;
  totalOutputs: number;
  summary: ImportSummary | null;
}

export interface FilterState {
  minStar: number | null;
  label: number;
  flag: number | null;
  folder: string | null;
  search: string;
  quick: string | null;
}

export interface SortState {
  key: string; // 'default' | 'time' | 'size' | 'name'
  desc: boolean;
}

export type ViewMode = 'wall' | 'grid';

export interface RowItem {
  index: number;
  aspect: number;
  fixedWidth?: number;
}

export interface Row {
  height: number;
  constrained: boolean;
  items: RowItem[];
  y: number;
  columns?: number;
}

export interface CardPlacement {
  item: PhotoItem;
  index: number;
  x: number;
  y: number;
  width: number;
  thumbHeight: number;
  totalHeight: number;
}

export interface DuplicateItem {
  i: number;
  n: string;
  d: string;
  p: string;
}

export interface ContextMenuState {
  index: number;
  x: number;
  y: number;
}

export interface LibraryReport {
  total: number;
  graded: number;
  fromIndex: number;
  readFromDisk: number;
  unreadable: number;
  elapsedMs: number;
}
