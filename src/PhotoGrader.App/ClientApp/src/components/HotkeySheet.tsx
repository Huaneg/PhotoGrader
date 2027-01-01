import { useEffect, useRef, useCallback } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { Transition } from 'motion/react';
import { motionTokens } from '../arc/motion-tokens';

interface HotkeySheetProps {
  open: boolean;
  onClose: () => void;
}

const fade: Transition = { duration: motionTokens.duration.instant };
const leave: Transition = { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.standard] };

export function HotkeySheet({ open, onClose }: HotkeySheetProps) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const openRef = useRef(open);
  const motionReduced = useReducedMotion();
  const reduced =
    motionReduced ||
    (typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches));

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (open) {
      const active = document.activeElement as HTMLElement | null;
      if (active && !document.getElementById('hotkeySheet')?.contains(active)) {
        triggerRef.current = active;
      } else {
        triggerRef.current = document.getElementById('btnHotkeys');
      }
    }
  }, [open]);

  const handleCloseAutoFocus = useCallback((e: Event) => {
    e.preventDefault();
    // 快速重开时，防止旧卸载回调将焦点夺回触发按钮
    if (openRef.current || document.querySelector('[role="dialog"][data-state="open"]')) {
      return;
    }
    (triggerRef.current || document.getElementById('btnHotkeys'))?.focus();
  }, []);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <AnimatePresence>
        {open && (
          <DialogPrimitive.Portal forceMount key="hotkey-dialog">
            <DialogPrimitive.Overlay asChild forceMount>
              <motion.div
                className="sheet"
                id="hotkeySheet"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, transition: reduced ? fade : leave }}
                transition={reduced ? fade : { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] }}
              >
                <DialogPrimitive.Content
                  className="sheetCard"
                  asChild
                  forceMount
                  aria-describedby={undefined}
                  onPointerDownOutside={() => onClose()}
                  onCloseAutoFocus={handleCloseAutoFocus}
                >
                  <motion.div
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={reduced ? { opacity: 0, transition: fade } : { opacity: 0, y: 4, scale: 0.98, transition: leave }}
                    transition={reduced ? fade : { default: motionTokens.spring.smooth, opacity: { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.enter] } }}
                  >
                    <div className="sheetHead">
                      <svg width="16" height="16"><use href="#i-keyboard" /></svg>
                      <DialogPrimitive.Title asChild>
                        <span>快捷键速查</span>
                      </DialogPrimitive.Title>
                      <DialogPrimitive.Close asChild>
                        <motion.button
                          type="button"
                          className="sheetClose"
                          id="hotkeyClose"
                          aria-label="关闭"
                          whileTap={reduced ? undefined : { scale: 0.92 }}
                          transition={motionTokens.spring.snappy}
                          onClick={onClose}
                        >
                          <svg width="15" height="15"><use href="#i-close" /></svg>
                        </motion.button>
                      </DialogPrimitive.Close>
                    </div>
                    <div className="sheetBody">
                      <div className="sheetCol">
                        <p className="sheetTitle">评分与标记</p>
                        <div className="sheetRow"><em>1 ~ 5</em><span>设置 1~5 星</span></div>
                        <div className="sheetRow"><em>0</em><span>清除星级</span></div>
                        <div className="sheetRow"><em>P</em><span>标记留用</span></div>
                        <div className="sheetRow"><em>X</em><span>标记排除</span></div>
                        <div className="sheetRow"><em>U</em><span>清除所有标记</span></div>
                        <div className="sheetRow"><em>R Y G B V</em><span>红 / 黄 / 绿 / 蓝 / 紫标签</span></div>
                      </div>
                      <div className="sheetCol">
                        <p className="sheetTitle">筛选</p>
                        <div className="sheetRow"><em>Shift+1~5</em><span>筛选该星级</span></div>
                        <div className="sheetRow"><em>Shift+P/X/U</em><span>筛选旗标</span></div>
                        <div className="sheetRow"><em>Shift+R/Y/G/B/V</em><span>筛选彩色标签</span></div>
                        <div className="sheetRow"><em>Ctrl+F</em><span>聚焦搜索框</span></div>
                        <div className="sheetRow"><em>Shift+A</em><span>清除全部筛选</span></div>
                        <div className="sheetRow"><em>Ctrl+A</em><span>全选当前视图</span></div>
                      </div>
                      <div className="sheetCol">
                        <p className="sheetTitle">浏览</p>
                        <div className="sheetRow"><em>双击</em><span>打开灯箱</span></div>
                        <div className="sheetRow"><em>← →</em><span>上一张 / 下一张</span></div>
                        <div className="sheetRow"><em>滚轮</em><span>灯箱内切换图片</span></div>
                        <div className="sheetRow"><em>Ctrl / Shift</em><span>多选 / 范围选择</span></div>
                        <div className="sheetRow"><em>右键</em><span>上下文菜单</span></div>
                        <div className="sheetRow"><em>Esc</em><span>关闭灯箱 / 菜单</span></div>
                      </div>
                    </div>
                  </motion.div>
                </DialogPrimitive.Content>
              </motion.div>
            </DialogPrimitive.Overlay>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </DialogPrimitive.Root>
  );
}
