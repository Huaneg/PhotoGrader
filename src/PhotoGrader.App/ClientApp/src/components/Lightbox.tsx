import { useEffect, useRef, useState } from 'react';
import { motion, useIsPresent, useReducedMotion } from 'motion/react';
import { PhotoItem, DuplicateItem, PromptInfo } from '../types';
import { LABEL_CLASS, LABEL_NAME } from '../utils';
import { motionTokens } from '../arc/motion-tokens';

interface LightboxProps {
  item: PhotoItem | null;
  index: number;
  position: number;
  totalInView: number;
  duplicates: DuplicateItem[];
  md5Pending: boolean;
  prompt: PromptInfo | null;
  promptLoading: boolean;
  session?: number;
  onClose: () => void;
  onStep: (delta: number) => void;
  onGrade: (index: number, delta: { rating?: number; flag?: number; label?: number }) => void;
  onArchive: (scope: 'self' | 'duplicates') => void;
  onOpenItem: (index: number) => void;
}

export function Lightbox({
  item,
  index,
  position,
  totalInView,
  duplicates,
  md5Pending,
  prompt,
  promptLoading,
  session,
  onClose,
  onStep,
  onGrade,
  onArchive,
  onOpenItem,
}: LightboxProps) {
  const lightboxRef = useRef<HTMLDivElement>(null);
  const lastWheelRef = useRef<number>(0);
  const closingRef = useRef(false);
  const [copied, setCopied] = useState(false);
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

  const handleStep = (delta: number) => {
    if (isExiting()) return;
    onStep(delta);
  };

  const handleGrade = (idx: number, delta: { rating?: number; flag?: number; label?: number }) => {
    if (isExiting()) return;
    onGrade(idx, delta);
  };

  const handleArchive = (scope: 'self' | 'duplicates') => {
    if (isExiting()) return;
    onArchive(scope);
  };

  const handleOpenItem = (idx: number) => {
    if (isExiting()) return;
    onOpenItem(idx);
  };

  // 滚轮切图：带 220ms 节流，防止连续飞速切换；退场期间禁止切图
  useEffect(() => {
    const el = lightboxRef.current;
    if (!el || !item) return;

    const onWheel = (e: WheelEvent) => {
      // 提示词面板自己滚动，不触发切图（该监听挂在祖先上，React 的 stopPropagation 来不及）
      const target = e.target as HTMLElement | null;
      if (target?.closest('.lbPrompt')) return;

      e.preventDefault();
      if (isExiting() || e.deltaY === 0) return;
      const now = Date.now();
      if (now - lastWheelRef.current < 220) return;
      lastWheelRef.current = now;
      handleStep(e.deltaY > 0 ? 1 : -1);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [item, isPresent]);

  // 挂载、重开或切图时确保重置 closingRef 并将焦点置于灯箱容器；退场期间不得再重定向焦点
  useEffect(() => {
    if (isPresent) {
      closingRef.current = false;
      lightboxRef.current?.focus();
    }
  }, [session, item?.p, index, isPresent]);

  if (!item) return null;

  const fullUrl = `/full/${encodeURIComponent(item.p)}?s=${item.s}`;
  const isFirst = position <= 0;
  const isLast = position >= totalInView - 1;

  const titleText = `${item.d ? `${item.d}／` : ''}${item.n}`;
  const displayText = `${item.n}${item.w && item.h ? `  ${item.w}×${item.h}` : ''}`;

  const promptText = prompt?.prompt ?? '';
  const createdText = prompt?.created && prompt.created > 0
    ? new Date(prompt.created).toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit',
      })
    : '';

  // 复制提示词；失败时短暂提示，不打断浏览
  const copyPrompt = () => {
    if (!promptText) return;
    navigator.clipboard.writeText(promptText).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => setCopied(false)
    );
  };

  useEffect(() => {
    setCopied(false);
  }, [item.p]);

  return (
    <motion.div
      className="lightbox"
      id="lightbox"
      ref={lightboxRef}
      tabIndex={-1}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={reduced ? { duration: 0 } : { duration: motionTokens.duration.fast, ease: motionTokens.ease.standard }}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <motion.button
        type="button"
        className="lbClose"
        id="lbClose"
        title="关闭 (Esc)"
        whileTap={reduced ? undefined : { scale: 0.92 }}
        transition={motionTokens.spring.snappy}
        onClick={handleClose}
      >
        <svg width="18" height="18"><use href="#i-close" /></svg>
      </motion.button>

      <motion.button
        type="button"
        className="lbNav prev"
        id="lbPrev"
        title="上一张 (←)"
        disabled={isFirst}
        whileTap={reduced || isFirst ? undefined : { scale: 0.92 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleStep(-1)}
      >
        <svg width="22" height="22"><use href="#i-arrow-left" /></svg>
      </motion.button>

      <motion.button
        type="button"
        className="lbNav next"
        id="lbNext"
        title="下一张 (→)"
        disabled={isLast}
        whileTap={reduced || isLast ? undefined : { scale: 0.92 }}
        transition={motionTokens.spring.snappy}
        onClick={() => handleStep(1)}
      >
        <svg width="22" height="22"><use href="#i-arrow-right" /></svg>
      </motion.button>

      <div className={`lbStage${item.hp ? ' withPrompt' : ''}`} id="lbStage" onClick={handleClose}>
        <motion.img
          key={item.p}
          id="lbImage"
          src={fullUrl}
          alt=""
          initial={reduced ? { opacity: 1 } : { opacity: 0.75 }}
          animate={{ opacity: 1 }}
          transition={{ duration: motionTokens.duration.instant, ease: motionTokens.ease.enter }}
        />
      </div>

      {/* 生图提示词：图片里带私有提示词时才出现 */}
      {item.hp ? (
        <div
          className="lbPrompt"
          id="lbPrompt"
          onClick={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <div className="lbPromptHead">
            <span className="lbPromptTitle">生图提示词</span>
            {promptText ? (
              <button
                type="button"
                className="lbPromptCopy"
                id="lbPromptCopy"
                title="复制提示词全文"
                onClick={copyPrompt}
              >
                {copied ? '已复制' : '复制'}
              </button>
            ) : null}
          </div>

          {promptLoading ? (
            <div className="lbPromptLoading">正在读取…</div>
          ) : promptText ? (
            <div className="lbPromptText" id="lbPromptText">{promptText}</div>
          ) : (
            <div className="lbPromptLoading error">{prompt?.error || '这张图的提示词读取失败'}</div>
          )}

          {promptText ? (
            <div className="lbPromptMeta">
              {prompt?.model ? <span title="生图模型">{prompt.model}</span> : null}
              {prompt?.task ? <span title={prompt.task}>任务 {prompt.task.slice(0, 10)}</span> : null}
              {createdText ? <span>{createdText}</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* MD5 与重复检测条 */}
      {md5Pending ? (
        <div className="lbDup" id="lbDup">
          <span>正在计算 MD5 …</span>
        </div>
      ) : !item.m ? (
        <div className="lbDup" id="lbDup">
          <span>MD5 计算失败（文件可能被占用或已移动）</span>
        </div>
      ) : duplicates.length > 0 ? (
        <div className="lbDup warn" id="lbDup">
          <span className="md5Text">MD5 {item.m.slice(0, 12)}…</span>
          <b>发现 {duplicates.length} 个内容完全相同的文件</b>
          {duplicates.map((dup) => (
            <span
              key={dup.i}
              className="dupItem"
              data-index={dup.i}
              title={dup.p}
              onClick={() => handleOpenItem(dup.i)}
            >
              {dup.d}／{dup.n}
            </span>
          ))}
          <span className="lbGroup dupActions">
            <motion.button
              type="button"
              className="lbBtn"
              id="lbArchiveSelf"
              whileTap={reduced ? undefined : { scale: 0.94 }}
              transition={motionTokens.spring.snappy}
              onClick={() => handleArchive('self')}
            >
              移除本张
            </motion.button>
            <motion.button
              type="button"
              className="lbBtn"
              id="lbArchiveDup"
              whileTap={reduced ? undefined : { scale: 0.94 }}
              transition={motionTokens.spring.snappy}
              onClick={() => handleArchive('duplicates')}
            >
              移除重复 <em>{duplicates.length}</em>
            </motion.button>
          </span>
        </div>
      ) : null}

      {/* 底部信息栏与操作条 */}
      <div className="lbBar">
        <span className="lbPos" id="lbPos">
          {position + 1} / {totalInView}
        </span>

        {/* 5 星打标 */}
        <span className="lbStars" id="lbStars">
          {[1, 2, 3, 4, 5].map((star) => {
            const on = star <= item.r;
            return (
              <motion.span
                key={star}
                className={`starText${on ? ' on' : ''}`}
                data-star={star}
                whileTap={reduced ? undefined : { scale: 1.25 }}
                transition={motionTokens.spring.snappy}
                onClick={() => handleGrade(index, { rating: item.r === star ? 0 : star })}
              >
                <svg width="19" height="19">
                  <use href={on ? '#i-star' : '#i-star-outline'} />
                </svg>
              </motion.span>
            );
          })}
        </span>

        {/* 旗标 */}
        <span className="lbGroup" id="lbFlags">
          <motion.button
            type="button"
            className={`lbBtn${item.f === 1 ? ' on' : ''}`}
            data-flag="1"
            whileTap={reduced ? undefined : { scale: 0.94 }}
            transition={motionTokens.spring.snappy}
            onClick={() => handleGrade(index, { flag: item.f === 1 ? 0 : 1 })}
          >
            <svg width="13" height="13"><use href="#i-flag" /></svg>留用<em>P</em>
          </motion.button>
          <motion.button
            type="button"
            className={`lbBtn${item.f === -1 ? ' on' : ''}`}
            data-flag="-1"
            whileTap={reduced ? undefined : { scale: 0.94 }}
            transition={motionTokens.spring.snappy}
            onClick={() => handleGrade(index, { flag: item.f === -1 ? 0 : -1 })}
          >
            <svg width="13" height="13"><use href="#i-ban" /></svg>排除<em>X</em>
          </motion.button>
          <motion.button
            type="button"
            className={`lbBtn${item.f === 0 ? ' on' : ''}`}
            data-flag="0"
            whileTap={reduced ? undefined : { scale: 0.94 }}
            transition={motionTokens.spring.snappy}
            onClick={() => handleGrade(index, { flag: 0 })}
          >
            <svg width="13" height="13"><use href="#i-clear" /></svg>清除<em>U</em>
          </motion.button>
        </span>

        {/* 色彩标签 */}
        <span className="lbGroup" id="lbLabels">
          {[1, 2, 3, 4, 5].map((code) => (
            <motion.button
              key={code}
              type="button"
              className={`lbDot ${LABEL_CLASS[code]}${item.l === code ? ' on' : ''}`}
              data-label={code}
              title={LABEL_NAME[code]}
              whileTap={reduced ? undefined : { scale: 0.85 }}
              transition={motionTokens.spring.snappy}
              onClick={() => handleGrade(index, { label: item.l === code ? 0 : code })}
            />
          ))}
          <motion.button
            type="button"
            className={`lbDot none${item.l === 0 ? ' on' : ''}`}
            data-label="0"
            title="无标签"
            whileTap={reduced ? undefined : { scale: 0.85 }}
            transition={motionTokens.spring.snappy}
            onClick={() => handleGrade(index, { label: 0 })}
          />
        </span>

        <span className="lbSpacer" />
        <span className="lbName" id="lbName" title={titleText}>
          {displayText}
        </span>
      </div>
    </motion.div>
  );
}
