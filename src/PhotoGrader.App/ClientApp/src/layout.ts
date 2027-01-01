import { PhotoItem, Row, CardPlacement } from './types';
import { GAP, FOOT_HEIGHT, MIN_CARD_WIDTH } from './utils';

export function aspectOf(item: PhotoItem): number {
  return item.w > 0 && item.h > 0 ? item.w / item.h : 16 / 9;
}

export function targetRowHeight(thumbWidth: number): number {
  return Math.round(thumbWidth * 0.62);
}

export function computeGridLayout(
  view: number[],
  items: PhotoItem[],
  thumbWidth: number,
  available: number
): { rows: Row[]; layoutWidth: number; stageWidth: number; stageHeight: number } {
  const target = Math.max(MIN_CARD_WIDTH, Math.round(thumbWidth * 0.72));
  const columns = Math.max(1, Math.floor((available + GAP) / (target + GAP)));
  const cellWidth = (available - GAP * (columns - 1)) / columns;
  const cellHeight = Math.round(cellWidth * 0.72);

  const rows: Row[] = [];
  for (let i = 0; i < view.length; i += columns) {
    const slice = view.slice(i, i + columns).map((index) => ({
      index,
      aspect: aspectOf(items[index]),
      fixedWidth: cellWidth,
    }));
    rows.push({ height: cellHeight, constrained: true, items: slice, columns, y: 0 });
  }

  let y = 0;
  for (const row of rows) {
    row.y = y;
    y += row.height + FOOT_HEIGHT + GAP;
  }

  return {
    rows,
    layoutWidth: available,
    stageWidth: available,
    stageHeight: Math.max(0, y - GAP),
  };
}

export function computeWallLayout(
  view: number[],
  items: PhotoItem[],
  thumbWidth: number,
  available: number
): { rows: Row[]; layoutWidth: number; stageWidth: number; stageHeight: number } {
  const wanted = targetRowHeight(thumbWidth);

  const rows: Row[] = [];
  let current: Array<{ index: number; aspect: number; fixedWidth?: number }> = [];
  let aspectSum = 0;
  let minAspect = Infinity;

  const flush = (isLast: boolean) => {
    if (current.length === 0) return;

    const gaps = GAP * (current.length - 1);
    const natural = (available - gaps) / aspectSum;
    const minimum = Math.max(wanted, MIN_CARD_WIDTH / minAspect);
    const constrained = isLast && natural > minimum;

    rows.push({
      height: constrained ? minimum : natural,
      constrained,
      items: current,
      y: 0,
    });

    current = [];
    aspectSum = 0;
    minAspect = Infinity;
  };

  for (const index of view) {
    const aspect = aspectOf(items[index]);
    // Keep enough width for five intact stars, even for very tall portraits.
    const nextHeight = (available - GAP * current.length) / (aspectSum + aspect);
    if (current.length > 0 && nextHeight * Math.min(minAspect, aspect) < MIN_CARD_WIDTH) flush(true);
    current.push({ index, aspect });
    aspectSum += aspect;
    minAspect = Math.min(minAspect, aspect);

    const gaps = GAP * (current.length - 1);
    if ((available - gaps) / aspectSum <= wanted) flush(false);
  }

  flush(true);

  let y = 0;
  for (const row of rows) {
    row.y = y;
    y += row.height + FOOT_HEIGHT + GAP;
  }

  return {
    rows,
    layoutWidth: available,
    stageWidth: available,
    stageHeight: Math.max(0, y - GAP),
  };
}

export function getVisibleCards(
  rows: Row[],
  layoutWidth: number,
  items: PhotoItem[],
  scrollTop: number,
  viewportHeight: number,
  margin = 400
): CardPlacement[] {
  const visible: CardPlacement[] = [];

  for (const row of rows) {
    if (row.y + row.height + FOOT_HEIGHT < scrollTop - margin) continue;
    if (row.y > scrollTop + viewportHeight + margin) break;

    const gaps = GAP * (row.items.length - 1);
    const usable = layoutWidth - gaps;
    const aspectSum = row.items.reduce((sum, entry) => sum + entry.aspect, 0);

    let x = 0;
    for (const entry of row.items) {
      let width: number;
      if (entry.fixedWidth) {
        width = entry.fixedWidth;
      } else if (row.constrained) {
        width = entry.aspect * row.height;
      } else {
        width = (entry.aspect / aspectSum) * usable;
      }

      visible.push({
        item: items[entry.index],
        index: entry.index,
        x,
        y: row.y,
        width,
        thumbHeight: row.height,
        totalHeight: row.height + FOOT_HEIGHT,
      });

      x += width + GAP;
    }
  }

  return visible;
}
