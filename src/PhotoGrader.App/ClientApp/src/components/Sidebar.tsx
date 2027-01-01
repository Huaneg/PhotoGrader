import React, { useState, useMemo } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { PhotoItem, FilterState, SortState } from '../types';
import { folderStats, buildFolderTree, isUnderFolder } from '../filter';
import { LABEL_NAME, LABEL_CLASS, isInternalDragActive, validateDropIndices, endInternalDrag, INTERNAL_DRAG_TYPE } from '../utils';
import { motionTokens } from '../arc/motion-tokens';

interface SidebarProps {
  items: PhotoItem[];
  filter: FilterState;
  sort: SortState;
  collapsedFolders: Set<string>;
  onFilterChange: (update: Partial<FilterState>) => void;
  onClearFilter: () => void;
  onSortChange: (sort: SortState) => void;
  onToggleFolderCollapse: (folder: string) => void;
  onMoveFilesToFolder: (indices: number[], folder: string) => void;
  onSetLabelForSelection: (indices: number[], label: number) => void;
  selection: Set<number>;
  root: string;
}

export function Sidebar({
  items,
  filter,
  sort,
  collapsedFolders,
  onFilterChange,
  onClearFilter,
  onSortChange,
  onToggleFolderCollapse,
  onMoveFilesToFolder,
  onSetLabelForSelection,
  selection: _selection,
  root,
}: SidebarProps) {
  const reduced = useReducedMotion();

  // 面板折叠状态
  const [collapsedMods, setCollapsedMods] = useState<Record<string, boolean>>({
    folders: false,
    quick: false,
    flags: false,
    ratings: false,
    labels: false,
  });

  const [dropFolderTarget, setDropFolderTarget] = useState<string | null>(null);
  const [dropLabelTarget, setDropLabelTarget] = useState<number | null>(null);

  const toggleMod = (mod: string) => {
    setCollapsedMods((prev) => ({ ...prev, [mod]: !prev[mod] }));
  };

  // 基础数据统计
  const alive = useMemo(() => items.filter((i) => !i.archived && !i.deleted), [items]);
  const scoped = useMemo(
    () => alive.filter((i) => filter.folder === null || isUnderFolder(i.d, filter.folder)),
    [alive, filter.folder]
  );

  // 文件夹统计与树形关系
  const stats = useMemo(() => folderStats(items), [items]);
  const childOf = useMemo(() => buildFolderTree(stats), [stats]);

  const selfCount = useMemo(() => new Map(stats), [stats]);
  const countSubtree = (name: string): number => {
    let total = selfCount.get(name) || 0;
    for (const child of childOf.get(name) || []) {
      total += countSubtree(child);
    }
    return total;
  };

  // 快速视图统计
  const quickCounts = useMemo(() => {
    return {
      picks: scoped.filter((i) => i.f === 1).length,
      rejected: scoped.filter((i) => i.f === -1).length,
      unculled: scoped.filter((i) => i.f === 0 && i.r === 0).length,
      duplicates: scoped.filter((i) => (i.dc ?? 0) > 1).length,
    };
  }, [scoped]);

  // 星级统计
  const starCounts = useMemo(() => {
    const counts = [0, 0, 0, 0, 0, 0];
    for (const item of scoped) counts[item.r] += 1;
    return counts;
  }, [scoped]);

  // 标签统计
  const labelCounts = useMemo(() => {
    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const item of scoped) counts[item.l] = (counts[item.l] || 0) + 1;
    return counts;
  }, [scoped]);

  // 旗标统计
  const flagCounts = useMemo(() => {
    const counts = { pick: 0, reject: 0, unflagged: 0 };
    for (const item of scoped) {
      if (item.f === 1) counts.pick++;
      else if (item.f === -1) counts.reject++;
      else counts.unflagged++;
    }
    return counts;
  }, [scoped]);

  // 目录和颜色标签两个入口使用同一套验证
  const canAcceptDrop = (e: React.DragEvent): boolean => {
    if (!isInternalDragActive()) return false;
    const types = e.dataTransfer?.types ? Array.from(e.dataTransfer.types) : [];
    return types.includes(INTERNAL_DRAG_TYPE);
  };

  // 拖拽处理：拖拽图片至目录移动
  const handleFolderDragOver = (e: React.DragEvent, folderName: string) => {
    if (!canAcceptDrop(e)) {
      e.dataTransfer.dropEffect = 'none';
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropFolderTarget !== folderName) setDropFolderTarget(folderName);
  };

  const handleFolderDragLeave = (folderName: string) => {
    if (dropFolderTarget === folderName) setDropFolderTarget(null);
  };

  const handleFolderDrop = (e: React.DragEvent, folderName: string) => {
    e.preventDefault();
    setDropFolderTarget(null);
    const indices = validateDropIndices(e, items.length, root);
    endInternalDrag();
    if (!indices || indices.length === 0) return;
    onMoveFilesToFolder(indices, folderName);
  };

  // 拖拽处理：拖拽图片至色块批量打标
  const handleLabelDragOver = (e: React.DragEvent, code: number) => {
    if (!canAcceptDrop(e)) {
      e.dataTransfer.dropEffect = 'none';
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (dropLabelTarget !== code) setDropLabelTarget(code);
  };

  const handleLabelDragLeave = (code: number) => {
    if (dropLabelTarget === code) setDropLabelTarget(null);
  };

  const handleLabelDrop = (e: React.DragEvent, code: number) => {
    e.preventDefault();
    setDropLabelTarget(null);
    const indices = validateDropIndices(e, items.length, root);
    endInternalDrag();
    if (!indices || indices.length === 0) return;
    onSetLabelForSelection(indices, code);
  };

  // 递归渲染文件夹树行
  const renderFolderRows = (name: string, depth: number): React.ReactNode => {
    const on = filter.folder === name;
    const kids = childOf.get(name) || [];
    const hasKids = kids.length > 0;
    const collapsed = collapsedFolders.has(name);
    const count = hasKids ? countSubtree(name) : (selfCount.get(name) || 0);

    const isDropping = dropFolderTarget === name;
    const indent = 5 + depth * 20;

    return (
      <React.Fragment key={name}>
        <div
          className={`row folderRow${on ? ' on' : ''}${isDropping ? ' dropOn' : ''}`}
          data-kind="folder"
          data-depth={depth}
          data-value={name}
          style={{ paddingLeft: `${indent}px` }}
          onClick={() => onFilterChange({ folder: filter.folder === name ? null : name })}
          onDragOver={(e) => handleFolderDragOver(e, name)}
          onDragLeave={() => handleFolderDragLeave(name)}
          onDrop={(e) => handleFolderDrop(e, name)}
        >
          {/* 层级引导虚线 */}
          {Array.from({ length: depth }).map((_, d) => (
            <span key={d} className="guide" style={{ left: `${10 + d * 20}px` }} />
          ))}

          {/* 展开/折叠箭头 */}
          <span
            className={`twist${hasKids ? '' : ' leaf'}`}
            onClick={(e) => {
              if (hasKids) {
                e.stopPropagation();
                onToggleFolderCollapse(name);
              }
            }}
          >
            {hasKids && (
              <svg width="9" height="9">
                <use href={collapsed ? '#i-chevron-right' : '#i-chevron-down'} />
              </svg>
            )}
          </span>

          <svg width="13" height="13" className="ri">
            <use href={hasKids ? '#i-folder-open' : (name === '.' ? '#i-library' : '#i-folder')} />
          </svg>

          <span className="rName" title={name === '.' ? '(根目录)' : name}>
            {name === '.' ? (
              <>
                <span className="segLeaf">根目录</span>
                <span className="segMeta">（整个图库）</span>
              </>
            ) : (
              <span className="segLeaf">{name.split('/').pop()}</span>
            )}
          </span>

          <span className="sNum">{count}</span>
        </div>

        {!collapsed && kids.map((child) => renderFolderRows(child, depth + 1))}
      </React.Fragment>
    );
  };

  const roots = childOf.get(null) || [];

  return (
    <aside className="sidebar" id="sidebar">
      <div className="sideScroll">
        {/* ① 图库与目录（核心置顶） */}
        <section className={`mod${collapsedMods.folders ? ' collapsed' : ''}${filter.folder !== null ? ' hasActive' : ''}`} data-mod="folders">
          <button
            type="button"
            className="modHead"
            aria-expanded={!collapsedMods.folders}
            onClick={() => toggleMod('folders')}
          >
            <motion.svg
              className="modArrow"
              width="11"
              height="11"
              animate={{ rotate: collapsedMods.folders ? 0 : 90 }}
              transition={reduced ? { duration: 0 } : motionTokens.spring.snappy}
            >
              <use href="#i-chevron" />
            </motion.svg>
            <span className="modTitle">图库与目录 (FOLDERS)</span>
            {filter.folder !== null && <span className="modBadge" id="foldersBadge">1</span>}
          </button>
          {/* Padding belongs inside the animated clip so its height can reach zero before unmount. */}
          <AnimatePresence initial={false}>
            {!collapsedMods.folders && (
              <motion.div
                key="folders-body"
                className="modBodyClip"
                initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
                style={{ overflow: 'hidden' }}
              >
                <div className="modBody">
                  <div className="sRows" id="libraryEntry">
                    <div
                      className={`row libEntry${filter.quick === null && filter.folder === null ? ' on' : ''}`}
                      data-kind="all"
                      onClick={() => onFilterChange({ quick: null, folder: null })}
                    >
                      <svg width="14" height="14" className="ri"><use href="#i-library" /></svg>
                      <span className="rName">全部相片</span>
                      <span className="sNum">{alive.length}</span>
                    </div>
                  </div>
                  <div className="sRows treeScroll" id="filterFolders">
                    {roots.length > 0 ? (
                      roots.map((rootName) => renderFolderRows(rootName, 0))
                    ) : (
                      <div className="treeEmpty">暂无子目录</div>
                    )}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {/* ② 快速审阅 */}
        <section className={`mod${collapsedMods.quick ? ' collapsed' : ''}${filter.quick !== null ? ' hasActive' : ''}`} data-mod="quick">
          <button
            type="button"
            className="modHead"
            aria-expanded={!collapsedMods.quick}
            onClick={() => toggleMod('quick')}
          >
            <motion.svg
              className="modArrow"
              width="11"
              height="11"
              animate={{ rotate: collapsedMods.quick ? 0 : 90 }}
              transition={reduced ? { duration: 0 } : motionTokens.spring.snappy}
            >
              <use href="#i-chevron" />
            </motion.svg>
            <span className="modTitle">快速审阅 (QUICK VIEWS)</span>
            {filter.quick !== null && <span className="modBadge" id="quickBadge">1</span>}
          </button>
          <AnimatePresence initial={false}>
            {!collapsedMods.quick && (
              <motion.div
                key="quick-body"
                className="modBodyClip"
                initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
                style={{ overflow: 'hidden' }}
              >
                <div className="modBody">
                  <div className="sRows" id="quickViews">
                    {[
                      { key: 'picks', label: '留用相片 (Pick)', icon: 'i-flag', cls: 'pick', count: quickCounts.picks },
                      { key: 'rejected', label: '排除相片 (Reject)', icon: 'i-ban', cls: 'reject', count: quickCounts.rejected },
                      { key: 'unculled', label: '未审阅 (Unculled)', icon: 'i-pending', cls: '', count: quickCounts.unculled },
                      { key: 'duplicates', label: '重复组 (Duplicates)', icon: 'i-duplicate', cls: '', count: quickCounts.duplicates, hot: true },
                    ].map((def) => {
                      const on = filter.quick === def.key;
                      return (
                        <div
                          key={def.key}
                          className={`row${on ? ' on' : ''}`}
                          data-kind="quick"
                          data-value={def.key}
                          onClick={() => onFilterChange({ quick: on ? null : def.key })}
                        >
                          <svg width="14" height="14" className={`ri${def.cls ? ` ${def.cls}` : ''}`}>
                            <use href={`#${def.icon}`} />
                          </svg>
                          <span className="rName">{def.label}</span>
                          <span className={`sNum${def.hot && def.count > 0 ? ' hot' : ''}`}>{def.count}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {/* ③ 旗标状态 */}
        <section className={`mod${collapsedMods.flags ? ' collapsed' : ''}${filter.flag !== null ? ' hasActive' : ''}`} data-mod="flags">
          <button
            type="button"
            className="modHead"
            aria-expanded={!collapsedMods.flags}
            onClick={() => toggleMod('flags')}
          >
            <motion.svg
              className="modArrow"
              width="11"
              height="11"
              animate={{ rotate: collapsedMods.flags ? 0 : 90 }}
              transition={reduced ? { duration: 0 } : motionTokens.spring.snappy}
            >
              <use href="#i-chevron" />
            </motion.svg>
            <span className="modTitle">旗标状态 (FLAGS)</span>
            {filter.flag !== null && <span className="modBadge" id="flagsBadge">1</span>}
            <span className="modHint">P / X / U</span>
          </button>
          <AnimatePresence initial={false}>
            {!collapsedMods.flags && (
              <motion.div
                key="flags-body"
                className="modBodyClip"
                initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
                style={{ overflow: 'hidden' }}
              >
                <div className="modBody">
                  <div className="sRows" id="filterFlags">
                    {[
                      { value: 1, text: '留用', icon: 'i-flag', cls: 'pick', count: flagCounts.pick },
                      { value: -1, text: '排除', icon: 'i-ban', cls: 'reject', count: flagCounts.reject },
                      { value: 0, text: '未标记', icon: 'i-flag-outline', cls: '', count: flagCounts.unflagged },
                    ].map((fDef) => {
                      const on = filter.flag === fDef.value;
                      return (
                        <div
                          key={fDef.value}
                          className={`row${on ? ' on' : ''}`}
                          data-kind="flag"
                          data-value={fDef.value}
                          onClick={() => onFilterChange({ flag: on ? null : fDef.value })}
                        >
                          <svg width="14" height="14" className={`ri${fDef.cls ? ` ${fDef.cls}` : ''}`}>
                            <use href={`#${fDef.icon}`} />
                          </svg>
                          <span className="rName">{fDef.text}</span>
                          <span className="sNum">{fDef.count}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {/* ④ 星级评级 */}
        <section className={`mod${collapsedMods.ratings ? ' collapsed' : ''}${filter.minStar !== null ? ' hasActive' : ''}`} data-mod="ratings">
          <button
            type="button"
            className="modHead"
            aria-expanded={!collapsedMods.ratings}
            onClick={() => toggleMod('ratings')}
          >
            <motion.svg
              className="modArrow"
              width="11"
              height="11"
              animate={{ rotate: collapsedMods.ratings ? 0 : 90 }}
              transition={reduced ? { duration: 0 } : motionTokens.spring.snappy}
            >
              <use href="#i-chevron" />
            </motion.svg>
            <span className="modTitle">星级评级 (RATINGS)</span>
            {filter.minStar !== null && <span className="modBadge" id="ratingsBadge">1</span>}
            <span className="modHint">1 ~ 5</span>
          </button>
          <AnimatePresence initial={false}>
            {!collapsedMods.ratings && (
              <motion.div
                key="ratings-body"
                className="modBodyClip"
                initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
                style={{ overflow: 'hidden' }}
              >
                <div className="modBody">
                  <div className="sRows" id="filterStars">
                    {/* 0 星: 未评分 */}
                    <div
                      className={`row${filter.minStar === 0 ? ' on' : ''}`}
                      data-kind="star"
                      data-value="0"
                      onClick={() => onFilterChange({ minStar: filter.minStar === 0 ? null : 0 })}
                    >
                      <svg width="13" height="13" className="ri"><use href="#i-star-outline" /></svg>
                      <span className="rName">未评分</span>
                      <span className="sNum">{starCounts[0]}</span>
                    </div>

                    {/* 5, 4, 3, 2, 1 星 */}
                    {[5, 4, 3, 2, 1].map((n) => {
                      const on = filter.minStar === n;
                      return (
                        <div
                          key={n}
                          className={`row${on ? ' on' : ''}`}
                          data-kind="star"
                          data-value={n}
                          onClick={() => onFilterChange({ minStar: on ? null : n })}
                        >
                          <span className="starStrip">
                            {[1, 2, 3, 4, 5].map((i) => (
                              <svg key={i} width="11" height="11" className={i > n ? 'empty' : undefined}>
                                <use href={i <= n ? '#i-star' : '#i-star-outline'} />
                              </svg>
                            ))}
                          </span>
                          <span className="sNum">{starCounts[n]}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>

        {/* ⑤ 色彩标签 */}
        <section className={`mod${collapsedMods.labels ? ' collapsed' : ''}${filter.label !== 0 ? ' hasActive' : ''}`} data-mod="labels">
          <button
            type="button"
            className="modHead"
            aria-expanded={!collapsedMods.labels}
            onClick={() => toggleMod('labels')}
          >
            <motion.svg
              className="modArrow"
              width="11"
              height="11"
              animate={{ rotate: collapsedMods.labels ? 0 : 90 }}
              transition={reduced ? { duration: 0 } : motionTokens.spring.snappy}
            >
              <use href="#i-chevron" />
            </motion.svg>
            <span className="modTitle">色彩标签 (COLOR LABELS)</span>
            {filter.label !== 0 && <span className="modBadge" id="labelsBadge">1</span>}
            <span className="modHint">6 ~ 9</span>
          </button>
          <AnimatePresence initial={false}>
            {!collapsedMods.labels && (
              <motion.div
                key="labels-body"
                className="modBodyClip"
                initial={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
                style={{ overflow: 'hidden' }}
              >
                <div className="modBody">
                  <div className="sRows" id="filterLabels">
                    <div className="labelChips">
                      {[1, 2, 3, 4, 5].map((code) => {
                        const on = filter.label === code;
                        const isDropping = dropLabelTarget === code;
                        return (
                          <div
                            key={code}
                            className={`labelChip${on ? ' on' : ''}${isDropping ? ' dropOn' : ''}`}
                            data-kind="label"
                            data-value={code}
                            title={`${LABEL_NAME[code]} · ${labelCounts[code] || 0} 张`}
                            onClick={() => onFilterChange({ label: on ? 0 : code })}
                            onDragOver={(e) => handleLabelDragOver(e, code)}
                            onDragLeave={() => handleLabelDragLeave(code)}
                            onDrop={(e) => handleLabelDrop(e, code)}
                          >
                            <span className={`tagDot ${LABEL_CLASS[code]}`} />
                            <span className="lcNum">{labelCounts[code] || 0}</span>
                          </div>
                        );
                      })}
                    </div>

                    {/* 不限标签复位行 */}
                    <div
                      className={`row labelNone${filter.label === 0 ? ' on' : ''}`}
                      data-kind="label"
                      data-value="0"
                      onClick={() => onFilterChange({ label: 0 })}
                    >
                      <span className="tagDot none" />
                      <span className="rName">不限标签</span>
                      <span className="sNum">{scoped.length}</span>
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </section>
      </div>

      {/* ⑥ 底部操作 */}
      <section className="sFoot">
        <div className="sortWrap">
          <svg className="si" width="13" height="13"><use href="#i-sort" /></svg>
          <span className="sortLabel">排序方式</span>
          <select
            id="sortSelect"
            value={sort.key}
            onChange={(e) => {
              const key = e.target.value;
              const desc = key === 'time'; // 时间默认降序，其余升序
              onSortChange({ key, desc });
            }}
          >
            <option value="default">默认顺序</option>
            <option value="time" data-desc="1">创建时间</option>
            <option value="size">文件大小</option>
            <option value="name">文件名</option>
          </select>
          <button
            type="button"
            className="sortDir"
            id="btnSortDir"
            title="切换升序 / 降序"
            disabled={sort.key === 'default'}
            style={{ opacity: sort.key === 'default' ? 0.35 : 1 }}
            onClick={() => onSortChange({ ...sort, desc: !sort.desc })}
          >
            {sort.key === 'default' ? '—' : sort.desc ? '↓' : '↑'}
          </button>
        </div>

        <motion.button
          type="button"
          className="clearBtn"
          id="btnClearFilter"
          onClick={onClearFilter}
          whileTap={reduced ? undefined : { scale: 0.98 }}
          transition={motionTokens.spring.snappy}
        >
          <svg width="14" height="14"><use href="#i-filter-off" /></svg>
          <span>重置所有筛选器</span>
        </motion.button>
      </section>
    </aside>
  );
}
