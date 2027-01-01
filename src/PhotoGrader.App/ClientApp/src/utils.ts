export const LABEL_NAME: Record<number, string> = { 1: '红', 2: '黄', 3: '绿', 4: '蓝', 5: '紫' };
export const LABEL_CLASS: Record<number, string> = { 1: 'red', 2: 'yellow', 3: 'green', 4: 'blue', 5: 'purple' };
export const LABEL_VAR: Record<number, string> = {
  1: 'var(--tag-red)',
  2: 'var(--tag-yellow)',
  3: 'var(--tag-green)',
  4: 'var(--tag-blue)',
  5: 'var(--tag-purple)',
};
export const LABEL_KEY: Record<string, number> = { r: 1, y: 2, g: 3, b: 4, v: 5 };

export const GAP = 8;
export const PAGE_PADDING = 12;
export const FOOT_HEIGHT = 28;
export const MIN_CARD_WIDTH = 96;
export const LABEL_OVERLAY_WIDTH = 164;

export const DPR = typeof window !== 'undefined'
  ? Math.min(Math.max(window.devicePixelRatio || 1, 1), 3)
  : 1;

export function formatSize(bytes: number): string {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export function sendHostCommand(payload: Record<string, unknown>): void {
  const bridge = (window as unknown as { chrome?: { webview?: { postMessage: (msg: unknown) => void } } })
    ?.chrome?.webview;
  if (bridge) {
    bridge.postMessage(payload);
  }
}

// 内部安全拖放来源标示与会话管理
export const INTERNAL_DRAG_TYPE = 'application/x-photograder-selection';

interface DragSession {
  indices: number[];
  root: string;
  generation: number;
}

let activeDragSession: DragSession | null = null;
let currentLibraryGeneration = 0;

export function invalidateDragSession(): void {
  currentLibraryGeneration++;
  activeDragSession = null;
}

export function startInternalDrag(indices: number[], root?: string): void {
  const trimmedRoot = root?.trim();
  if (!trimmedRoot) {
    activeDragSession = null;
    return;
  }
  if (!Array.isArray(indices)) {
    activeDragSession = null;
    return;
  }
  const valid: number[] = [];
  for (const item of indices) {
    if (
      typeof item === 'number' &&
      Number.isInteger(item) &&
      Number.isFinite(item) &&
      item >= 0
    ) {
      valid.push(item);
    }
  }
  const unique = Array.from(new Set(valid));
  if (unique.length === 0) {
    activeDragSession = null;
    return;
  }
  activeDragSession = {
    indices: unique,
    root: trimmedRoot,
    generation: currentLibraryGeneration,
  };
}

export function endInternalDrag(): void {
  invalidateDragSession();
}

export function isInternalDragActive(): boolean {
  return activeDragSession !== null && activeDragSession.indices.length > 0;
}

export function getInternalDragIndices(): number[] | null {
  return activeDragSession ? [...activeDragSession.indices] : null;
}

/**
 * 严格验证拖拽放置的索引来源与数据合法性：
 * 1. 必须具备处于当前图库代次且根路径匹配的活动内部拖拽会话（无内部会话绝不放行）
 * 2. MIME 名称不是可信来源证明，严禁凭外部 MIME 或文本单独放行
 * 3. 校验整数、有限值、非负且严格在图库有效范围 [0, itemsLength)
 * 4. 严禁隐式转换（null, 空串, 布尔值均被剔除）
 * 5. 自动去重
 * 6. 任意外部任意文本或非法值均返回 null，不触发任何宿主操作
 */
export function validateDropIndices(
  e: React.DragEvent,
  itemsLength: number,
  currentRoot?: string
): number[] | null {
  if (!activeDragSession) {
    return null;
  }

  if (activeDragSession.generation !== currentLibraryGeneration) {
    activeDragSession = null;
    return null;
  }

  const trimmedRoot = currentRoot?.trim();
  if (!trimmedRoot || !activeDragSession.root || activeDragSession.root !== trimmedRoot) {
    return null;
  }

  const types = e.dataTransfer?.types ? Array.from(e.dataTransfer.types) : [];
  if (!types.includes(INTERNAL_DRAG_TYPE)) {
    return null;
  }

  if (e.dataTransfer) {
    try {
      const dataStr = e.dataTransfer.getData(INTERNAL_DRAG_TYPE);
      if (dataStr) {
        const parsed = JSON.parse(dataStr);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return null;
        }
        if (typeof parsed.root !== 'string' || parsed.root.trim() !== trimmedRoot) {
          return null;
        }
      }
    } catch {
      return null;
    }
  }

  const valid: number[] = [];
  for (const item of activeDragSession.indices) {
    if (
      typeof item === 'number' &&
      Number.isInteger(item) &&
      Number.isFinite(item) &&
      item >= 0 &&
      item < itemsLength
    ) {
      valid.push(item);
    }
  }

  if (valid.length === 0) return null;
  return Array.from(new Set(valid));
}


