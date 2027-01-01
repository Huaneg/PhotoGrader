import { useEffect, useLayoutEffect, useRef } from 'react';
import { motion, useIsPresent, useReducedMotion } from 'motion/react';
import { PhotoItem } from '../types';
import { formatSize, LABEL_CLASS, LABEL_NAME } from '../utils';
import { motionTokens } from '../arc/motion-tokens';

interface ContextMenuProps {
  item: PhotoItem | null;
  index: number;
  x: number;
  y: number;
  onClose: () => void;
  onGrade: (index: number, delta: { rating?: number; flag?: number; label?: number }) => void;
  onCopyPath: (index: number) => void;
  onReveal: (index: number) => void;
  onRecycle: (index: number) => void;
  onViewDuplicates: (index: number) => void;
}

let activeGestureCleanup: (() => void) | null = null;

/**
 * 完整消费菜单外部关闭手势直到其彻底结束。
 * 不依赖 ContextMenu 组件生命周期或退场动画时长，
 * 无论用户按住 40ms（reduced-motion 快速卸载）还是 300ms+（普通退场），
 * 均在 window 顶层捕获并拦截全部后续事件 (mousedown/pointerup/mouseup/click)，绝不穿透到背景卡片。
 */
function absorbOutsideDismissGesture() {
  if (activeGestureCleanup) {
    activeGestureCleanup();
    activeGestureCleanup = null;
  }

  const events = [
    'mousedown',
    'pointerup',
    'mouseup',
    'click',
    'pointercancel',
  ] as const;

  let safetyTimer: ReturnType<typeof setTimeout> | null = null;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (safetyTimer) clearTimeout(safetyTimer);
    if (clickTimer) clearTimeout(clickTimer);
    activeGestureCleanup = null;
    for (const ev of events) {
      window.removeEventListener(ev, onGestureEvent, true);
    }
  };

  const onGestureEvent = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();

    if (e.type === 'click') {
      cleanup();
    } else if (e.type === 'pointerup' || e.type === 'mouseup') {
      if (!clickTimer) {
        clickTimer = setTimeout(cleanup, 120);
      }
    }
  };

  for (const ev of events) {
    window.addEventListener(ev, onGestureEvent, true);
  }

  safetyTimer = setTimeout(cleanup, 4000);
  activeGestureCleanup = cleanup;
}

export function ContextMenu({
  item,
  index,
  x,
  y,
  onClose,
  onGrade,
  onCopyPath,
  onReveal,
  onRecycle,
  onViewDuplicates,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  const isPresent = useIsPresent();
  const motionReduced = useReducedMotion();
  const reduced =
    motionReduced ||
    (typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches));

  const isExiting = () => closingRef.current || !isPresent;

  const handleClose = () => {
    if (isExiting()) return;
    closingRef.current = true;
    onClose();
  };

  const handleAction = (action: () => void) => {
    if (isExiting()) return;
    closingRef.current = true;
    action();
    onClose();
  };

  // 边界约束：确保菜单不会超出屏幕右侧或下边缘
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;

    let posX = x;
    let posY = y;

    const rect = el.getBoundingClientRect();
    if (posX + rect.width > window.innerWidth) {
      posX = Math.max(4, window.innerWidth - rect.width - 6);
    }
    if (posY + rect.height > window.innerHeight) {
      posY = Math.max(4, window.innerHeight - rect.height - 6);
    }

    el.style.left = `${posX}px`;
    el.style.top = `${posY}px`;
  }, [x, y]);

  // 点击外部或按 Esc 键关闭右键菜单（完整拦截外部点击序列，绝不穿透到底层触发选择或操作）
  useEffect(() => {
    const isOutside = (target: EventTarget | null) => {
      if (!menuRef.current) return false;
      if (target instanceof Node) {
        return !menuRef.current.contains(target);
      }
      return true;
    };

    const onPointerDownCapture = (e: PointerEvent) => {
      if (isOutside(e.target)) {
        if (e.button === 0) {
          absorbOutsideDismissGesture();
          e.stopPropagation();
          e.preventDefault();
          handleClose();
        } else {
          // 右键点击外部时关闭当前菜单，但放行事件使新卡片接收右键
          handleClose();
        }
      }
    };

    const onMouseDownCapture = (e: MouseEvent) => {
      if (isOutside(e.target)) {
        if (e.button === 0) {
          absorbOutsideDismissGesture();
          e.stopPropagation();
          e.preventDefault();
          handleClose();
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };

    window.addEventListener('pointerdown', onPointerDownCapture, true);
    window.addEventListener('mousedown', onMouseDownCapture, true);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('pointerdown', onPointerDownCapture, true);
      window.removeEventListener('mousedown', onMouseDownCapture, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose, isPresent]);

  if (!item) return null;

  const sizeText = formatSize(item.s);
  const dimText = item.w && item.h ? `${item.w}×${item.h}` : '尺寸未知';
  const starText = item.r > 0 ? `${item.r} 星` : '未评分';
  const flagText = item.f === 1 ? ' · 已留用' : item.f === -1 ? ' · 已排除' : '';

  return (
    <motion.div
      className="ctxMenu"
      id="ctxMenu"
      ref={menuRef}
      style={{
        left: `${x}px`,
        top: `${y}px`,
        transformOrigin: 'top left',
        pointerEvents: isExiting() ? 'none' : 'auto',
      }}
      initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
      transition={reduced ? { duration: 0 } : { duration: motionTokens.duration.fast, ease: motionTokens.ease.standard }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ctxHead">
        <div className="ctxName" title={item.n}>{item.n}</div>
        <div className="ctxMeta">{dimText} · {sizeText} · {starText}{flagText}</div>
      </div>

      <motion.button
        type="button"
        className="ctxItem"
        data-act="pick"
        whileTap={reduced ? undefined : { scale: 0.98 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleAction(() => onGrade(index, { flag: 1 }))}
      >
        <svg width="15" height="15" className="ci"><use href="#i-flag" /></svg>
        <span className="ctxText">标记为留用</span>
        <em>P</em>
      </motion.button>

      <motion.button
        type="button"
        className="ctxItem"
        data-act="reject"
        whileTap={reduced ? undefined : { scale: 0.98 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleAction(() => onGrade(index, { flag: -1 }))}
      >
        <svg width="15" height="15" className="ci"><use href="#i-ban" /></svg>
        <span className="ctxText">标记为排除</span>
        <em>X</em>
      </motion.button>

      <motion.button
        type="button"
        className="ctxItem"
        data-act="clear"
        whileTap={reduced ? undefined : { scale: 0.98 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleAction(() => onGrade(index, { flag: 0, rating: 0, label: 0 }))}
      >
        <svg width="15" height="15" className="ci"><use href="#i-clear" /></svg>
        <span className="ctxText">清除所有标记</span>
        <em>U</em>
      </motion.button>

      <div className="ctxSep" />

      {/* 色彩标签横排：点击不关闭菜单，允许连续调整 */}
      <div className="ctxTags">
        <span className="ctxTagLabel">
          <svg width="15" height="15" className="ci"><use href="#i-palette" /></svg>
          <span>色彩标签</span>
        </span>
        {[1, 2, 3, 4, 5].map((code) => (
          <motion.button
            key={code}
            type="button"
            className={`ctxTag ${LABEL_CLASS[code]}${item.l === code ? ' on' : ''}`}
            data-tag={code}
            title={LABEL_NAME[code]}
            whileTap={reduced ? undefined : { scale: 0.88 }}
            transition={motionTokens.spring.snappy}
            onClick={() => {
              if (isExiting()) return;
              onGrade(index, { label: item.l === code ? 0 : code });
            }}
          />
        ))}
        <motion.button
          type="button"
          className={`ctxTag none${item.l === 0 ? ' on' : ''}`}
          data-tag="0"
          title="无标签"
          whileTap={reduced ? undefined : { scale: 0.88 }}
          transition={motionTokens.spring.snappy}
          onClick={() => {
            if (isExiting()) return;
            onGrade(index, { label: 0 });
          }}
        />
      </div>

      {(item.dc ?? 0) > 1 && (
        <motion.button
          type="button"
          className="ctxItem"
          data-act="duplicates"
          whileTap={reduced ? undefined : { scale: 0.98 }}
          transition={motionTokens.spring.snappy}
          onClick={() => handleAction(() => onViewDuplicates(index))}
        >
          <svg width="15" height="15" className="ci"><use href="#i-duplicate" /></svg>
          <span className="ctxText">查看 {item.dc} 张重复副本</span>
        </motion.button>
      )}

      <div className="ctxSep" />

      <motion.button
        type="button"
        className="ctxItem"
        data-act="copyPath"
        whileTap={reduced ? undefined : { scale: 0.98 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleAction(() => onCopyPath(index))}
      >
        <svg width="15" height="15" className="ci"><use href="#i-copy" /></svg>
        <span className="ctxText">复制完整路径</span>
        <em>Ctrl+C</em>
      </motion.button>

      <motion.button
        type="button"
        className="ctxItem"
        data-act="reveal"
        whileTap={reduced ? undefined : { scale: 0.98 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleAction(() => onReveal(index))}
      >
        <svg width="15" height="15" className="ci"><use href="#i-reveal" /></svg>
        <span className="ctxText">在资源管理器中定位</span>
      </motion.button>

      <motion.button
        type="button"
        className="ctxItem danger"
        data-act="recycle"
        whileTap={reduced ? undefined : { scale: 0.98 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleAction(() => onRecycle(index))}
      >
        <svg width="15" height="15" className="ci"><use href="#i-trash" /></svg>
        <span className="ctxText">移入回收站</span>
        <em>Delete</em>
      </motion.button>
    </motion.div>
  );
}
