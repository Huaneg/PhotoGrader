import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { AnimatePresence } from 'motion/react';
import {
  PhotoItem,
  FilterState,
  SortState,
  ViewMode,
  DuplicateItem,
  ContextMenuState,
  PromptInfo,
  ImportJobState,
} from './types';
import { computeFilteredView, isUnderFolder } from './filter';
import { computeWallLayout, computeGridLayout } from './layout';
import {
  sendHostCommand,
  LABEL_KEY,
  startInternalDrag,
  endInternalDrag,
  invalidateDragSession,
  INTERNAL_DRAG_TYPE,
} from './utils';
import { Topbar } from './components/Topbar';
import { Sidebar } from './components/Sidebar';
import { Wall } from './components/Wall';
import { Statusbar } from './components/Statusbar';
import { Lightbox } from './components/Lightbox';
import { ContextMenu } from './components/ContextMenu';
import { HotkeySheet } from './components/HotkeySheet';
import { ImportOverlay } from './components/ImportOverlay';

export function App() {
  const [items, setItems] = useState<PhotoItem[]>([]);
  const [root, setRoot] = useState<string>('');
  const [filter, setFilter] = useState<FilterState>({
    minStar: null,
    label: 0,
    flag: null,
    folder: null,
    search: '',
    quick: null,
  });
  const [sort, setSort] = useState<SortState>({ key: 'default', desc: false });
  const [viewMode, setViewMode] = useState<ViewMode>('wall');
  const [thumbWidth, setThumbWidth] = useState<number>(180);
  const [layoutWidth, setLayoutWidth] = useState<number>(1200);

  const [selection, setSelection] = useState<Set<number>>(new Set());
  const [lastClicked, setLastClicked] = useState<number | null>(null);

  const [lightboxIndex, setLightboxIndex] = useState<number>(-1);
  const [lightboxSession, setLightboxSession] = useState<number>(0);
  const [duplicates, setDuplicates] = useState<DuplicateItem[]>([]);
  const [md5Pending, setMd5Pending] = useState<boolean>(false);
  const [promptInfo, setPromptInfo] = useState<PromptInfo | null>(null);
  const [promptLoading, setPromptLoading] = useState<boolean>(false);
  const [importJob, setImportJob] = useState<ImportJobState | null>(null);
  const archiveFromPosRef = useRef<number>(-1);
  const lastClosedIndexRef = useRef<number>(-1);
  const reportRef = useRef<any>(null);

  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [statusText, setStatusText] = useState<string>('就绪');
  const [readyKind, setReadyKind] = useState<string>('ok');
  const [md5, setMd5] = useState<{ done: number; total: number }>({ done: 0, total: 0 });

  const [hotkeysOpen, setHotkeysOpen] = useState<boolean>(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const contextMenuRef = useRef(contextMenu);
  contextMenuRef.current = contextMenu;

  const closeContextMenu = useCallback(() => {
    contextMenuRef.current = null;
    setContextMenu(null);
  }, []);

  // 1. 视觉列表（view 中存放当前可见 items 的 index）
  // 遵循原 app.js 业务语义：作为独立状态管理，仅在加载图库、用户调整筛选/排序、或归档/删除时重算；
  // 评分更新 (gradeUpdated) 回传时绝不调用 applyFilter() 驱逐当前卡片，防止审阅中卡片从光标下瞬间消失。
  const [view, setView] = useState<number[]>([]);

  // 2. 布局计算
  const layout = useMemo(() => {
    return viewMode === 'grid'
      ? computeGridLayout(view, items, thumbWidth, layoutWidth)
      : computeWallLayout(view, items, thumbWidth, layoutWidth);
  }, [view, items, thumbWidth, layoutWidth, viewMode]);

  // 3. 最新状态 Ref，解决全局事件与宿主监听闭包陈旧问题
  const stateRef = useRef({
    items,
    root,
    filter,
    sort,
    viewMode,
    thumbWidth,
    layoutWidth,
    selection,
    lastClicked,
    lightboxIndex,
    duplicates,
    md5Pending,
    collapsedFolders,
    view,
    rows: layout.rows,
  });

  stateRef.current = {
    items,
    root,
    filter,
    sort,
    viewMode,
    thumbWidth,
    layoutWidth,
    selection,
    lastClicked,
    lightboxIndex,
    duplicates,
    md5Pending,
    collapsedFolders,
    view,
    rows: layout.rows,
  };

  // 4. 打开灯箱与请求 MD5
  // 打开灯箱：若已有选区且包含该项，保留多选；否则单选该项
  const openLightbox = useCallback((index: number) => {
    const targetItem = stateRef.current.items[index];
    if (!targetItem) return;

    stateRef.current.lightboxIndex = index;
    setLightboxIndex(index);
    setLightboxSession((s) => s + 1);
    setLastClicked(index);

    setSelection((prev) => {
      if (prev.has(index)) return prev;
      return new Set<number>([index]);
    });

    setDuplicates([]);
    setMd5Pending(!targetItem.m);
    setPromptInfo(null);
    const hasPrompt = (targetItem.hp ?? 0) > 0;
    setPromptLoading(hasPrompt);

    sendHostCommand({ cmd: 'needMd5', index });
    if (hasPrompt) sendHostCommand({ cmd: 'getPrompt', index });

    // 确保内部焦点协调归属于灯箱容器
    requestAnimationFrame(() => {
      document.getElementById('lightbox')?.focus();
    });
  }, []);

  const closeLightbox = useCallback(() => {
    lastClosedIndexRef.current = stateRef.current.lightboxIndex;
    stateRef.current.lightboxIndex = -1;
    setLightboxIndex(-1);
    setPromptInfo(null);
    setPromptLoading(false);
  }, []);

  const handleLightboxExitComplete = useCallback(() => {
    // 只有在灯箱确实完全退出（未在退场期间被快速重开）时，才协调归还焦点
    if (stateRef.current.lightboxIndex >= 0) return;
    const closedIndex = lastClosedIndexRef.current;
    if (closedIndex >= 0) {
      const card = document.querySelector(`.card[data-index="${closedIndex}"]`) as HTMLElement | null;
      if (card) {
        card.focus();
        return;
      }
    }
    const wall = document.getElementById('wall');
    wall?.focus();
  }, []);

  // 灯箱翻页：旧版语义是翻页时清空原多选，只选中当前翻到的单张图片
  const stepLightbox = useCallback((delta: number) => {
    const curView = stateRef.current.view;
    const curIndex = stateRef.current.lightboxIndex;
    const pos = curView.indexOf(curIndex);
    if (pos < 0) return;

    const nextPos = pos + delta;
    if (nextPos < 0 || nextPos >= curView.length) return;

    const nextIndex = curView[nextPos];
    const targetItem = stateRef.current.items[nextIndex];
    if (!targetItem) return;

    setLightboxIndex(nextIndex);
    setLastClicked(nextIndex);
    // 翻页仅选中当前图片
    setSelection(new Set<number>([nextIndex]));
    setDuplicates([]);
    setMd5Pending(!targetItem.m);
    setPromptInfo(null);
    const hasPrompt = (targetItem.hp ?? 0) > 0;
    setPromptLoading(hasPrompt);

    sendHostCommand({ cmd: 'needMd5', index: nextIndex });
    if (hasPrompt) sendHostCommand({ cmd: 'getPrompt', index: nextIndex });
  }, []);

  // 5. 打标动作统一触发宿主 setGrade 命令（以宿主回传为准）
  const handleGrade = useCallback((index: number, delta: { rating?: number; flag?: number; label?: number }) => {
    sendHostCommand({ cmd: 'setGrade', index, ...delta });
  }, []);

  const handleContextGrade = useCallback(
    (index: number, delta: { rating?: number; flag?: number; label?: number }) => {
      if (!contextMenuRef.current) return;
      handleGrade(index, delta);
    },
    [handleGrade]
  );

  // 筛选与排序处理：旧版行为是筛选、清空筛选、排序均清空选区，且不在 React state updater 内更新其他状态
  const handleFilterChange = useCallback((update: Partial<FilterState>) => {
    invalidateDragSession();
    const curFilter = stateRef.current.filter;
    const nextFilter = { ...curFilter, ...update };
    const curItems = stateRef.current.items;
    const curSort = stateRef.current.sort;
    const nextView = computeFilteredView(curItems, nextFilter, curSort);

    stateRef.current.filter = nextFilter;
    stateRef.current.view = nextView;
    stateRef.current.selection = new Set();
    stateRef.current.lastClicked = null;

    setFilter(nextFilter);
    setView(nextView);
    setSelection(new Set());
    setLastClicked(null);
  }, []);

  const handleClearFilter = useCallback(() => {
    invalidateDragSession();
    const defaultFilter: FilterState = {
      minStar: null,
      label: 0,
      flag: null,
      folder: null,
      search: '',
      quick: null,
    };
    const curItems = stateRef.current.items;
    const curSort = stateRef.current.sort;
    const nextView = computeFilteredView(curItems, defaultFilter, curSort);

    stateRef.current.filter = defaultFilter;
    stateRef.current.view = nextView;
    stateRef.current.selection = new Set();
    stateRef.current.lastClicked = null;

    setFilter(defaultFilter);
    setView(nextView);
    setSelection(new Set());
    setLastClicked(null);
  }, []);

  const handleSortChange = useCallback((newSort: SortState) => {
    invalidateDragSession();
    const curItems = stateRef.current.items;
    const curFilter = stateRef.current.filter;
    const nextView = computeFilteredView(curItems, curFilter, newSort);

    stateRef.current.sort = newSort;
    stateRef.current.view = nextView;
    stateRef.current.selection = new Set();
    stateRef.current.lastClicked = null;

    setSort(newSort);
    setView(nextView);
    setSelection(new Set());
    setLastClicked(null);
  }, []);

  const handleSearchChange = useCallback((search: string) => {
    handleFilterChange({ search });
  }, [handleFilterChange]);

  // 6. 宿主消息统一分发
  const onHostMessage = useCallback((message: any) => {
    if (!message || typeof message !== 'object') return;

    if (message.type === 'library') {
      reportRef.current = message.report || null;
      invalidateDragSession();
      const newItems = message.items || [];
      setRoot(message.root);
      setItems(newItems);
      closeLightbox();
      setSelection(new Set());
      setLastClicked(null);
      setMd5({ done: 0, total: 0 });
      setDuplicates([]);
      setMd5Pending(false);

      const nextView = computeFilteredView(newItems, stateRef.current.filter, stateRef.current.sort);
      setView(nextView);

      const report = message.report || {};
      setStatusText(
        `已加载 ${report.total} 张 · 索引命中 ${report.fromIndex} · 实读 ${report.readFromDisk}`
        + ` · 已评分 ${report.graded} · 用时 ${Math.round(report.elapsedMs)} ms`
      );
      setReadyKind('ok');
      return;
    }

    if (message.type === 'gradeUpdated') {
      const idx = message.index;
      setItems((prev) => {
        if (!prev[idx]) return prev;
        const next = [...prev];
        next[idx] = {
          ...next[idx],
          r: message.rating,
          f: message.flag,
          l: message.label,
        };
        return next;
      });
      // 遵循原 app.js 业务语义：评分回传时不重新筛选 view，防止审阅中卡片从当前视口消失
      return;
    }

    if (message.type === 'md5') {
      const idx = message.index;
      setItems((prev) => {
        if (!prev[idx]) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], m: message.md5 };
        return next;
      });

      if (stateRef.current.lightboxIndex === idx) {
        setMd5Pending(false);
        setDuplicates(message.duplicates || []);
      }
      return;
    }

    if (message.type === 'archived') {
      invalidateDragSession();
      const fromPos = archiveFromPosRef.current;
      archiveFromPosRef.current = -1;

      const indicesSet = new Set(message.indices || []);
      setItems((prev) => {
        return prev.map((item, idx) => {
          if (indicesSet.has(idx)) return { ...item, archived: true };
          return item;
        });
      });

      setView((prev) => prev.filter((i) => !indicesSet.has(i)));

      setSelection((prev) => {
        const next = new Set<number>();
        for (const idx of prev) {
          if (!indicesSet.has(idx)) next.add(idx);
        }
        return next;
      });

      // 灯箱顺势接续浏览
      if (
        typeof message.nextIndex === 'number' &&
        message.nextIndex >= 0 &&
        stateRef.current.items[message.nextIndex] &&
        !indicesSet.has(message.nextIndex) &&
        !stateRef.current.items[message.nextIndex].archived
      ) {
        openLightbox(message.nextIndex);
        return;
      }

      if (message.self || message.sourceGone) {
        const curView = stateRef.current.view.filter((i) => !indicesSet.has(i));
        if (fromPos >= 0 && fromPos < curView.length) {
          openLightbox(curView[fromPos]);
          return;
        }
        if (curView.length === 0) {
          closeLightbox();
          return;
        }
        openLightbox(curView[curView.length - 1]);
        return;
      }

      if (!message.self && stateRef.current.lightboxIndex >= 0) {
        sendHostCommand({ cmd: 'needMd5', index: stateRef.current.lightboxIndex });
      }
      return;
    }

    if (message.type === 'deleted') {
      invalidateDragSession();
      const idx = message.index;
      setItems((prev) => {
        if (!prev[idx]) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], deleted: true };
        return next;
      });

      setView((prev) => prev.filter((i) => i !== idx));

      setSelection((prev) => {
        const next = new Set(prev);
        next.delete(idx);
        return next;
      });

      if (stateRef.current.lightboxIndex === idx) {
        closeLightbox();
      }
      return;
    }

    if (message.type === 'duplicates') {
      const dupMap = new Map<number, number>();
      for (const flagged of message.items || []) {
        dupMap.set(flagged.i, flagged.c);
      }

      setItems((prev) => {
        return prev.map((item, idx) => {
          const c = dupMap.get(idx) || 0;
          if (item.dc === c) return item;
          return { ...item, dc: c };
        });
      });
      return;
    }

    if (message.type === 'md5Progress') {
      setMd5({ done: message.done, total: message.total });
      if (message.done >= message.total && message.total > 0) {
        setStatusText(`MD5 计算完成：${message.done} / ${message.total}`);
        setReadyKind('ok');
      } else {
        setStatusText(`正在计算 MD5：${message.done} / ${message.total}`);
        setReadyKind('busy');
      }
      return;
    }

    if (message.type === 'prompt') {
      if (message.index !== stateRef.current.lightboxIndex) return;
      setPromptInfo(message);
      setPromptLoading(false);
      return;
    }

    if (message.type === 'importProgress') {
      const part = message.partCount ? `${message.partIndex}/${message.partCount}` : '';
      setStatusText(
        `${message.stage || '正在导入'}${part ? ` · 第 ${part} 卷` : ''}`
        + ` · 已扫描 ${message.scanned ?? 0}${message.totalImages ? `/${message.totalImages}` : ''}`
        + ` · 已导入 ${message.imported ?? 0}${message.totalOutputs ? `/${message.totalOutputs}` : ''}`
      );
      setReadyKind('busy');
      setImportJob({
        done: false,
        stage: message.stage || '正在导入',
        partIndex: message.partIndex ?? 0,
        partCount: message.partCount ?? 0,
        scanned: message.scanned ?? 0,
        imported: message.imported ?? 0,
        totalImages: message.totalImages ?? 0,
        totalOutputs: message.totalOutputs ?? 0,
        summary: null,
      });
      return;
    }

    if (message.type === 'importDone') {
      setSelection(new Set());
      setLastClicked(null);
      setStatusText(
        `导入完成：${message.imported ?? 0} 张 · 跳过参考图 ${message.skippedReferences ?? 0}`
        + ` · 已导入过 ${message.skippedExisting ?? 0} · 失败 ${message.failed ?? 0}`
        + ` → ${message.destination || ''}`
      );
      setReadyKind('ok');
      setImportJob((prev) => ({
        done: true,
        stage: '完成',
        partIndex: prev?.partIndex ?? 0,
        partCount: prev?.partCount ?? 0,
        scanned: message.scanned ?? prev?.scanned ?? 0,
        imported: message.imported ?? prev?.imported ?? 0,
        totalImages: message.scanned ?? prev?.totalImages ?? 0,
        totalOutputs: message.outputs ?? prev?.totalOutputs ?? 0,
        summary: {
          imported: message.imported ?? 0,
          skippedReferences: message.skippedReferences ?? 0,
          skippedExisting: message.skippedExisting ?? 0,
          failed: message.failed ?? 0,
          missing: message.missing ?? 0,
          tasks: message.tasks ?? 0,
          outputs: message.outputs ?? 0,
          scanned: message.scanned ?? 0,
          elapsedMs: message.elapsedMs ?? 0,
          destination: message.destination || '',
        },
      }));
      return;
    }

    if (message.type === 'status') {
      setStatusText(message.text || '');
      if (message.kind) setReadyKind(message.kind);
      return;
    }

    if (message.type === 'rootChanged') {
      invalidateDragSession();
      setRoot(message.path || '');
      return;
    }
  }, [openLightbox, closeLightbox]);

  const onHostMessageRef = useRef(onHostMessage);
  onHostMessageRef.current = onHostMessage;

  // 7. 注册 WebView2 监听并在挂载完成后严格发送一次 ready 握手
  // 先监听再握手；借助短定时器合并 StrictMode 下的快速双重挂载，避免重复扫描；
  // 并在卸载时执行完整的监听与分发器 cleanup，支持真实重新挂载。
  useEffect(() => {
    const bridge = (window as any).chrome?.webview;

    const handleMessage = (event: any) => {
      onHostMessageRef.current(event?.data ?? event);
    };

    if (bridge) {
      bridge.addEventListener('message', handleMessage);
    }

    (window as any).__dispatchHostMessage = (msg: any) => {
      onHostMessageRef.current(msg);
    };

    const readyTimer = setTimeout(() => {
      sendHostCommand({ cmd: 'ready' });
    }, 0);

    return () => {
      clearTimeout(readyTimer);
      invalidateDragSession();
      if (bridge) {
        bridge.removeEventListener('message', handleMessage);
      }
      delete (window as any).__dispatchHostMessage;
    };
  }, []);

  // 8. 调试入口挂载（通过 getter 动态读取最新 stateRef，避免闭包陈旧）
  useEffect(() => {
    (window as any).__openLightbox = (index: number) => openLightbox(index);
    (window as any).__setViewMode = (mode: ViewMode) => setViewMode(mode);
    (window as any).__toggleHotkeys = (show?: boolean) => {
      setHotkeysOpen((prev) => (show === undefined ? !prev : show));
    };
    (window as any).__startInternalDrag = (indices: number[], dragRoot?: string) =>
      startInternalDrag(indices, dragRoot ?? stateRef.current.root);
    (window as any).__endInternalDrag = endInternalDrag;
    (window as any).__invalidateDragSession = invalidateDragSession;

    Object.defineProperty(window, '__state', {
      get: () => {
        const cur = stateRef.current;
        return {
          root: cur.root,
          items: cur.items,
          view: cur.view,
          selection: cur.selection,
          lastClicked: cur.lastClicked,
          filter: cur.filter,
          sort: cur.sort,
          viewMode: cur.viewMode,
          thumbWidth: cur.thumbWidth,
          rows: cur.rows,
          layoutWidth: cur.layoutWidth,
          lightboxIndex: cur.lightboxIndex,
          duplicates: cur.duplicates,
          md5Pending: cur.md5Pending,
          archiveFromPos: archiveFromPosRef.current,
          md5,
          collapsedFolders: cur.collapsedFolders,
          report: reportRef.current,
          statusText,
        };
      },
      configurable: true,
    });

    return () => {
      delete (window as any).__openLightbox;
      delete (window as any).__setViewMode;
      delete (window as any).__toggleHotkeys;
      delete (window as any).__startInternalDrag;
      delete (window as any).__endInternalDrag;
      delete (window as any).__invalidateDragSession;
    };
  }, [openLightbox, md5]);

  // 全局拖拽结束清理内部拖拽状态
  useEffect(() => {
    const handleDragEnd = () => {
      endInternalDrag();
    };
    window.addEventListener('dragend', handleDragEnd);
    return () => window.removeEventListener('dragend', handleDragEnd);
  }, []);

  // 9. 全局键盘快捷键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      ) {
        return;
      }

      const key = e.key;
      const lower = key.toLowerCase();

      // 速查面板或模态弹窗打开时，阻止所有全局快捷键穿透到背景卡片；Esc 关闭面板
      if (hotkeysOpen || document.querySelector('[role="dialog"]')) {
        if (key === 'Escape') {
          e.preventDefault();
          if (importJob) {
            // 导入进行中不允许关掉进度面板，结束后允许 Esc 关闭
            if (importJob.done) setImportJob(null);
          } else {
            setHotkeysOpen(false);
          }
        }
        return;
      }

      // 右键上下文菜单打开时，阻止全局快捷键穿透；Esc 关闭菜单
      if (contextMenu !== null) {
        if (key === 'Escape') {
          e.preventDefault();
          closeContextMenu();
        }
        return;
      }

      // 灯箱模式快捷键
      const curLightbox = stateRef.current.lightboxIndex;
      if (curLightbox >= 0) {
        if (key === 'Escape') {
          e.preventDefault();
          closeLightbox();
        } else if (key === 'ArrowLeft') {
          e.preventDefault();
          stepLightbox(-1);
        } else if (key === 'ArrowRight') {
          e.preventDefault();
          stepLightbox(1);
        } else if (key >= '0' && key <= '5') {
          e.preventDefault();
          handleGrade(curLightbox, { rating: Number(key) });
        } else if (LABEL_KEY[lower]) {
          e.preventDefault();
          handleGrade(curLightbox, { label: LABEL_KEY[lower] });
        } else if (lower === 'p') {
          e.preventDefault();
          handleGrade(curLightbox, { flag: 1 });
        } else if (lower === 'x') {
          e.preventDefault();
          handleGrade(curLightbox, { flag: -1 });
        } else if (lower === 'u') {
          e.preventDefault();
          handleGrade(curLightbox, { rating: 0, flag: 0, label: 0 });
        }
        return;
      }

      // 全选
      if ((e.ctrlKey || e.metaKey) && lower === 'a') {
        e.preventDefault();
        setSelection(new Set(stateRef.current.view));
        return;
      }

      // Shift 前缀筛选快捷键
      if (e.shiftKey) {
        let handled = true;
        if (lower === 'p') {
          handleFilterChange({ flag: stateRef.current.filter.flag === 1 ? null : 1 });
        } else if (lower === 'x') {
          handleFilterChange({ flag: stateRef.current.filter.flag === -1 ? null : -1 });
        } else if (lower === 'u') {
          handleFilterChange({ flag: stateRef.current.filter.flag === 0 ? null : 0 });
        } else if (lower === 'a') {
          handleClearFilter();
        } else if ('12345'.includes(key)) {
          const val = Number(key);
          handleFilterChange({ minStar: stateRef.current.filter.minStar === val ? null : val });
        } else if (LABEL_KEY[lower]) {
          const val = LABEL_KEY[lower];
          handleFilterChange({ label: stateRef.current.filter.label === val ? 0 : val });
        } else {
          handled = false;
        }

        if (handled) e.preventDefault();
        return;
      }

      // 图库选区操作
      const curSel = stateRef.current.selection;
      if (curSel.size === 0) return;

      if (key >= '0' && key <= '5') {
        e.preventDefault();
        const rating = Number(key);
        for (const idx of curSel) handleGrade(idx, { rating });
      } else if (LABEL_KEY[lower]) {
        e.preventDefault();
        const label = LABEL_KEY[lower];
        for (const idx of curSel) handleGrade(idx, { label });
      } else if (lower === 'p') {
        e.preventDefault();
        for (const idx of curSel) handleGrade(idx, { flag: 1 });
      } else if (lower === 'x') {
        e.preventDefault();
        for (const idx of curSel) handleGrade(idx, { flag: -1 });
      } else if (lower === 'u') {
        e.preventDefault();
        for (const idx of curSel) handleGrade(idx, { rating: 0, flag: 0, label: 0 });
      } else if (key === 'Enter') {
        e.preventDefault();
        const first = Array.from(curSel)[0];
        if (first !== undefined) openLightbox(first);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hotkeysOpen, contextMenu, importJob, closeLightbox, stepLightbox, handleGrade, openLightbox, handleFilterChange, handleClearFilter]);

  // 10. 卡片点击与选区逻辑（保护双击，不销毁 DOM）
  const handleCardClick = useCallback((index: number, e: React.MouseEvent) => {
    setContextMenu(null);

    // 右上角复选框点击
    const isCheck = (e.target as HTMLElement).closest('.cardCheck');
    if (isCheck) {
      setSelection((prev) => {
        const next = new Set(prev);
        if (next.has(index)) next.delete(index);
        else next.add(index);
        return next;
      });
      setLastClicked(index);
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      setSelection((prev) => {
        const next = new Set(prev);
        if (next.has(index)) next.delete(index);
        else next.add(index);
        return next;
      });
    } else if (e.shiftKey && stateRef.current.lastClicked !== null) {
      const curView = stateRef.current.view;
      const from = curView.indexOf(stateRef.current.lastClicked);
      const to = curView.indexOf(index);
      if (from >= 0 && to >= 0) {
        const [lo, hi] = from < to ? [from, to] : [to, from];
        setSelection((prev) => {
          const next = new Set(prev);
          for (let i = lo; i <= hi; i++) next.add(curView[i]);
          return next;
        });
      }
    } else {
      setSelection((prev) => {
        if (prev.size === 1 && prev.has(index)) {
          return new Set();
        }
        const next = new Set<number>();
        next.add(index);
        return next;
      });
    }

    setLastClicked(index);
  }, []);

  // 11. 卡片拖拽发起
  const handleCardDragStart = useCallback((index: number, e: React.DragEvent) => {
    let targets: number[];
    if (!stateRef.current.selection.has(index)) {
      const next = new Set<number>([index]);
      setSelection(next);
      stateRef.current.selection = next;
      targets = [index];
    } else {
      targets = Array.from(stateRef.current.selection);
    }

    const curRoot = stateRef.current.root;
    startInternalDrag(targets, curRoot);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(INTERNAL_DRAG_TYPE, JSON.stringify({ root: curRoot, indices: targets }));
    e.dataTransfer.setData('text/plain', targets.join(','));
  }, []);

  // 12. 右键菜单
  const handleCardContextMenu = useCallback((index: number, mouseX: number, mouseY: number) => {
    setContextMenu({ index, x: mouseX, y: mouseY });
  }, []);

  // 13. 重复组组数计算：若当前目录范围有重复，统计全库重复组数；若当前范围无重复则隐藏
  const dupGroupsCount = useMemo(() => {
    const aliveItems = items.filter((i) => !i.archived && !i.deleted);
    const scoped = aliveItems.filter(
      (i) => filter.folder === null || isUnderFolder(i.d, filter.folder)
    );
    const hasDups = scoped.some((i) => (i.dc ?? 0) > 1);
    if (!hasDups) return 0;

    const groups = new Set<string>();
    for (const item of aliveItems) {
      if ((item.dc ?? 0) > 1) {
        groups.add(item.m || item.p);
      }
    }
    return groups.size;
  }, [items, filter.folder]);

  // 14. 归档操作与灯箱受保护动作门禁（关闭开始后绝不再下发业务指令）
  const handleArchive = useCallback((scope: 'self' | 'duplicates') => {
    const curIdx = stateRef.current.lightboxIndex;
    if (curIdx < 0) return;
    archiveFromPosRef.current = stateRef.current.view.indexOf(curIdx);
    sendHostCommand({ cmd: 'archive', index: curIdx, scope });
  }, []);

  const handleLightboxGrade = useCallback(
    (index: number, delta: { rating?: number; flag?: number; label?: number }) => {
      if (stateRef.current.lightboxIndex < 0) return;
      handleGrade(index, delta);
    },
    [handleGrade]
  );

  const handleLightboxStep = useCallback(
    (delta: number) => {
      if (stateRef.current.lightboxIndex < 0) return;
      stepLightbox(delta);
    },
    [stepLightbox]
  );

  const totalAlive = useMemo(() => items.filter((i) => !i.archived && !i.deleted).length, [items]);

  const activeLightboxItem = lightboxIndex >= 0 ? items[lightboxIndex] : null;
  const lightboxPosition = useMemo(
    () => (lightboxIndex >= 0 ? view.indexOf(lightboxIndex) : -1),
    [lightboxIndex, view]
  );

  return (
    <>
      {/* 顶部导航栏 */}
      <Topbar
        root={root}
        totalAlive={totalAlive}
        dupGroupsCount={dupGroupsCount}
        search={filter.search}
        thumbWidth={thumbWidth}
        viewMode={viewMode}
        onCopyRoot={() => {
          if (root) {
            navigator.clipboard.writeText(root).then(
              () => setStatusText('图库路径已复制到剪贴板'),
              () => setStatusText('复制失败')
            );
          }
        }}
        onSwitchRoot={() => sendHostCommand({ cmd: 'switchRoot' })}
        onSearchChange={handleSearchChange}
        onThumbWidthChange={setThumbWidth}
        onViewModeChange={setViewMode}
        onSelectAll={() => {
          setSelection(new Set(view));
          setLastClicked(view.length ? view[view.length - 1] : null);
        }}
        onPickAll={() => {
          const targets = selection.size > 0 ? Array.from(selection) : view;
          for (const idx of targets) handleGrade(idx, { flag: 1 });
          setStatusText(`已对 ${targets.length} 张设为留用`);
        }}
        onOpenHotkeys={() => setHotkeysOpen(true)}
        onRefresh={() => {
          setSelection(new Set());
          sendHostCommand({ cmd: 'refresh' });
        }}
        onImportBackup={() => sendHostCommand({ cmd: 'importBackup' })}
      />

      {/* 侧栏筛选器 */}
      <Sidebar
        items={items}
        filter={filter}
        sort={sort}
        collapsedFolders={collapsedFolders}
        onFilterChange={handleFilterChange}
        onClearFilter={handleClearFilter}
        onSortChange={handleSortChange}
        onToggleFolderCollapse={(folder) =>
          setCollapsedFolders((prev) => {
            const next = new Set(prev);
            if (next.has(folder)) next.delete(folder);
            else next.add(folder);
            return next;
          })
        }
        onMoveFilesToFolder={(indices, folder) => {
          sendHostCommand({ cmd: 'moveFiles', indices, folder });
        }}
        onSetLabelForSelection={(indices, label) => {
          for (const idx of indices) handleGrade(idx, { label });
        }}
        selection={selection}
        root={root}
      />

      {/* 主工作区：图片墙 */}
      <Wall
        items={items}
        view={view}
        rows={layout.rows}
        layoutWidth={layout.layoutWidth}
        stageWidth={layout.stageWidth}
        stageHeight={layout.stageHeight}
        selection={selection}
        onLayoutWidthChange={setLayoutWidth}
        onCardClick={handleCardClick}
        onCardDoubleClick={openLightbox}
        onCardContextMenu={handleCardContextMenu}
        onCardDragStart={handleCardDragStart}
        onGrade={handleGrade}
        onCloseContextMenu={() => setContextMenu(null)}
      />

      {/* 底部状态栏 */}
      <Statusbar
        statusText={statusText}
        readyKind={readyKind}
        md5Done={md5.done}
        md5Total={md5.total}
        visibleCount={view.length}
        selectionCount={selection.size}
        selectionBytes={useMemo(() => {
          let b = 0;
          for (const i of selection) b += items[i]?.s || 0;
          return b;
        }, [items, selection])}
      />

      {/* 灯箱（大图全屏预览） */}
      <AnimatePresence onExitComplete={handleLightboxExitComplete}>
        {lightboxIndex >= 0 && (
          <Lightbox
            key="lightbox-view"
            session={lightboxSession}
            item={activeLightboxItem}
            index={lightboxIndex}
            position={lightboxPosition}
            totalInView={view.length}
            duplicates={duplicates}
            md5Pending={md5Pending}
            prompt={promptInfo}
            promptLoading={promptLoading}
            onClose={closeLightbox}
            onStep={handleLightboxStep}
            onGrade={handleLightboxGrade}
            onArchive={handleArchive}
            onOpenItem={openLightbox}
          />
        )}
      </AnimatePresence>

      {/* 导入备份包进度/结果 */}
      {importJob && (
        <ImportOverlay job={importJob} onClose={() => setImportJob(null)} />
      )}

      {/* 右键上下文菜单 */}
      <AnimatePresence>
        {contextMenu !== null && (
          <ContextMenu
            key={`ctx-${contextMenu.index}-${contextMenu.x}-${contextMenu.y}`}
            item={items[contextMenu.index]}
            index={contextMenu.index}
            x={contextMenu.x}
            y={contextMenu.y}
            onClose={closeContextMenu}
            onGrade={handleContextGrade}
            onCopyPath={(idx) => sendHostCommand({ cmd: 'copyPath', index: idx })}
            onReveal={(idx) => sendHostCommand({ cmd: 'revealInExplorer', index: idx })}
            onRecycle={(idx) => sendHostCommand({ cmd: 'delete', index: idx })}
            onViewDuplicates={openLightbox}
          />
        )}
      </AnimatePresence>

      {/* 快捷键速查面板 */}
      <HotkeySheet open={hotkeysOpen} onClose={() => setHotkeysOpen(false)} />
    </>
  );
}
