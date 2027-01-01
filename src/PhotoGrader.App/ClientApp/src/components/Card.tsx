import React, { memo, useRef, useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { PhotoItem } from '../types';
import { DPR, LABEL_CLASS, LABEL_NAME, LABEL_OVERLAY_WIDTH } from '../utils';
import { motionTokens } from '../arc/motion-tokens';

interface CardProps {
  item: PhotoItem;
  index: number;
  x: number;
  y: number;
  width: number;
  thumbHeight: number;
  totalHeight: number;
  selected: boolean;
  onClick: (index: number, e: React.MouseEvent) => void;
  onDoubleClick: (index: number) => void;
  onContextMenu: (index: number, mouseX: number, mouseY: number) => void;
  onDragStart: (index: number, e: React.DragEvent) => void;
  onGrade: (index: number, delta: { rating?: number; flag?: number; label?: number }) => void;
}

export const Card = memo(function Card({
  item,
  index,
  x,
  y,
  width,
  thumbHeight,
  totalHeight,
  selected,
  onClick,
  onDoubleClick,
  onContextMenu,
  onDragStart,
  onGrade,
}: CardProps) {
  const requestWidth = Math.min(1024, Math.ceil(width * DPR));
  const thumbUrl = `/thumb/${encodeURIComponent(item.p)}?w=${requestWidth}&s=${item.s}`;

  const motionReduced = useReducedMotion();
  const reduced =
    motionReduced ||
    (typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches));
  const mountedRef = useRef(false);
  const prevPropsRef = useRef({ r: item.r, f: item.f, l: item.l, selected });

  const popTransition = {
    duration: motionTokens.duration.fast,
    ease: motionTokens.ease.standard,
    times: [0, 0.4, 1],
  };

  useEffect(() => {
    mountedRef.current = true;
  }, []);

  const isRealChange = mountedRef.current;
  const ratingChanged = isRealChange && prevPropsRef.current.r !== item.r;
  const labelChanged = isRealChange && prevPropsRef.current.l !== item.l;
  const selectionChanged = isRealChange && prevPropsRef.current.selected !== selected;

  useEffect(() => {
    prevPropsRef.current = { r: item.r, f: item.f, l: item.l, selected };
  });

  const handleClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;

    // 1. 点星星打分
    const starEl = target.closest('.starText') as HTMLElement | null;
    if (starEl && starEl.dataset.star) {
      e.stopPropagation();
      const star = Number(starEl.dataset.star);
      onGrade(index, { rating: item.r === star ? 0 : star });
      return;
    }

    // 2. 点彩色圆点打标签
    const labelEl = target.closest('.labelPick') as HTMLElement | null;
    if (labelEl && labelEl.dataset.label) {
      e.stopPropagation();
      const label = Number(labelEl.dataset.label);
      onGrade(index, { label: item.l === label ? 0 : label });
      return;
    }

    // 3. 选区点击由卡片统一处理（含右上角复选框、Ctrl、Shift 等）
    onClick(index, e);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    onContextMenu(index, e.clientX, e.clientY);
  };

  return (
    <div
      className={`card${width < LABEL_OVERLAY_WIDTH ? ' narrow' : ''}${selected ? ' sel' : ''}${item.f === -1 ? ' rejected' : ''}`}
      draggable={true}
      data-index={index}
      tabIndex={0}
      style={{
        left: `${x}px`,
        top: `${y}px`,
        width: `${width}px`,
        height: `${totalHeight}px`,
      }}
      onClick={handleClick}
      onDoubleClick={() => onDoubleClick(index)}
      onContextMenu={handleContextMenu}
      onDragStart={(e) => onDragStart(index, e)}
    >
      <div className="thumb" style={{ backgroundImage: `url('${thumbUrl}')`, height: `${thumbHeight}px` }}>
        <AnimatePresence initial={false}>
          {item.f === 1 && (
            <motion.span
              key="pick"
              className="flagBadge picked"
              initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
              transition={motionTokens.spring.snappy}
            >
              <svg width="11" height="11"><use href="#i-flag" /></svg>
              PICK
            </motion.span>
          )}
          {item.f === -1 && (
            <motion.span
              key="reject"
              className="flagBadge rejected"
              initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
              transition={motionTokens.spring.snappy}
            >
              <svg width="11" height="11"><use href="#i-ban" /></svg>
            </motion.span>
          )}
        </AnimatePresence>
        {(item.dc ?? 0) > 1 && (
          <span className="dupBadge" title={`有 ${item.dc} 个内容完全相同的文件`}>
            <svg width="10" height="10"><use href="#i-duplicate" /></svg>
            ×{item.dc} 重复
          </span>
        )}
        <motion.span
          className="cardCheck"
          animate={selectionChanged && selected && !reduced ? { scale: [1, 1.25, 1] } : { scale: 1 }}
          transition={popTransition}
        >
          <svg width="11" height="11"><use href="#i-check" /></svg>
        </motion.span>
      </div>

      <div className="foot">
        <span className="stars">
          {[1, 2, 3, 4, 5].map((star) => {
            const on = star <= item.r;
            return (
              <motion.span
                key={star}
                className={`starText${on ? ' on' : ''}`}
                data-star={star}
                animate={ratingChanged && star === item.r && !reduced ? { scale: [1, 1.3, 1] } : { scale: 1 }}
                transition={popTransition}
              >
                <svg width="13" height="13">
                  <use href={on ? '#i-star' : '#i-star-outline'} />
                </svg>
              </motion.span>
            );
          })}
        </span>

        <span className="footLabels">
          {[1, 2, 3, 4, 5].map((code) => {
            const isCur = item.l === code;
            return (
              <motion.button
                key={code}
                type="button"
                className={`labelPick ${LABEL_CLASS[code]}${isCur ? ' on cur' : ''}`}
                data-label={code}
                title={`${LABEL_NAME[code]}标签`}
                animate={labelChanged && isCur && !reduced ? { scale: [1, 1.35, 1] } : { scale: 1 }}
                whileTap={reduced ? undefined : { scale: 0.85 }}
                transition={popTransition}
              />
            );
          })}
        </span>
      </div>
    </div>
  );
});
