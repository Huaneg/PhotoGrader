import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { PhotoItem, Row } from '../types';
import { getVisibleCards } from '../layout';
import { Card } from './Card';
import { formatSize, PAGE_PADDING } from '../utils';
import { motionTokens } from '../arc/motion-tokens';

interface WallProps {
  items: PhotoItem[];
  view: number[];
  rows: Row[];
  layoutWidth: number;
  stageWidth: number;
  stageHeight: number;
  selection: Set<number>;
  onLayoutWidthChange: (width: number) => void;
  onCardClick: (index: number, e: React.MouseEvent) => void;
  onCardDoubleClick: (index: number) => void;
  onCardContextMenu: (index: number, x: number, y: number) => void;
  onCardDragStart: (index: number, e: React.DragEvent) => void;
  onGrade: (index: number, delta: { rating?: number; flag?: number; label?: number }) => void;
  onCloseContextMenu: () => void;
}

export function Wall({
  items,
  view,
  rows,
  layoutWidth,
  stageWidth,
  stageHeight,
  selection,
  onLayoutWidthChange,
  onCardClick,
  onCardDoubleClick,
  onCardContextMenu,
  onCardDragStart,
  onGrade,
  onCloseContextMenu,
}: WallProps) {
  const wallRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(800);
  const scrollRafRef = useRef<number>(0);
  const resizeRafRef = useRef<number>(0);
  const reduced = useReducedMotion();

  // 监听容器尺寸变化（含垂直滚动条出现/消失引起的宽度变化）
  useEffect(() => {
    const el = wallRef.current;
    if (!el) return;

    const measure = () => {
      const avail = Math.max(120, el.clientWidth - PAGE_PADDING * 2);
      onLayoutWidthChange(avail);
      setViewportHeight(el.clientHeight);
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        if (resizeRafRef.current) return;
        resizeRafRef.current = requestAnimationFrame(() => {
          resizeRafRef.current = 0;
          measure();
        });
      });
      observer.observe(el);
      return () => {
        observer.disconnect();
        if (resizeRafRef.current) cancelAnimationFrame(resizeRafRef.current);
      };
    }
  }, [onLayoutWidthChange]);

  const handleScroll = useCallback(() => {
    onCloseContextMenu();
    if (scrollRafRef.current) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0;
      if (wallRef.current) {
        setScrollTop(wallRef.current.scrollTop);
      }
    });
  }, [onCloseContextMenu]);

  // 裁剪计算视口可见范围内的卡片，DOM 数量与视口大小绑定，不受万张大图库影响
  const visibleCards = useMemo(() => {
    return getVisibleCards(rows, layoutWidth, items, scrollTop, viewportHeight);
  }, [rows, layoutWidth, items, scrollTop, viewportHeight]);

  // HUD 统计信息计算
  const selectedBytes = useMemo(() => {
    let sum = 0;
    for (const index of selection) {
      sum += items[index]?.s || 0;
    }
    return sum;
  }, [items, selection]);

  const hudText = selection.size > 0
    ? `${selection.size} 项选中${selectedBytes ? ` (${formatSize(selectedBytes)})` : ''}`
    : `共 ${view.length} 张`;

  return (
    <main className="workspace">
      <div className="wall" id="wall" ref={wallRef} tabIndex={-1} onScroll={handleScroll}>
        <div
          className="stage"
          id="stage"
          style={{ width: `${stageWidth}px`, height: `${stageHeight}px` }}
        >
          {visibleCards.map((card) => (
            <Card
              key={card.item.p}
              item={card.item}
              index={card.index}
              x={card.x}
              y={card.y}
              width={card.width}
              thumbHeight={card.thumbHeight}
              totalHeight={card.totalHeight}
              selected={selection.has(card.index)}
              onClick={onCardClick}
              onDoubleClick={onCardDoubleClick}
              onContextMenu={onCardContextMenu}
              onDragStart={onCardDragStart}
              onGrade={onGrade}
            />
          ))}
        </div>
      </div>

      <AnimatePresence>
        {view.length === 0 && (
          <motion.p
            key="empty"
            className="empty"
            id="emptyHint"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={reduced ? { duration: 0 } : { duration: motionTokens.duration.fast, ease: motionTokens.ease.standard }}
          >
            <svg width="40" height="40"><use href="#i-search" /></svg>
            <span>没有符合条件的图片</span>
          </motion.p>
        )}
      </AnimatePresence>

      {/* 底部浮动 HUD：键盘指引与已选统计 */}
      <div className="hud" id="hud">
        <span className="hudKey"><em>P</em>留用</span>
        <span className="hudSep" />
        <span className="hudKey"><em>X</em>排除</span>
        <span className="hudSep" />
        <span className="hudKey"><em>1~5</em>定星</span>
        <span className="hudSep" />
        <span className="hudKey"><em>双击</em>灯箱</span>
        <span className="hudSep" />
        <motion.span
          key={hudText}
          className="hudInfo"
          id="hudInfo"
          initial={reduced ? { opacity: 1 } : { opacity: 0.6 }}
          animate={{ opacity: 1 }}
          transition={{ duration: motionTokens.duration.instant }}
        >
          {hudText}
        </motion.span>
      </div>
    </main>
  );
}
