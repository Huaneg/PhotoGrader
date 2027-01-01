import { useRef, useEffect } from 'react';
import { ViewMode } from '../types';
import Button from '../arc/button/button';
import SegmentedControl from '../arc/segmented-control/segmented-control';

interface TopbarProps {
  root: string;
  totalAlive: number;
  dupGroupsCount: number;
  search: string;
  thumbWidth: number;
  viewMode: ViewMode;
  onCopyRoot: () => void;
  onSwitchRoot: () => void;
  onSearchChange: (search: string) => void;
  onThumbWidthChange: (width: number) => void;
  onViewModeChange: (mode: ViewMode) => void;
  onSelectAll: () => void;
  onPickAll: () => void;
  onOpenHotkeys: () => void;
  onRefresh: () => void;
  onImportBackup: () => void;
}

export function Topbar({
  root,
  totalAlive,
  dupGroupsCount,
  search,
  thumbWidth,
  viewMode,
  onCopyRoot,
  onSwitchRoot,
  onSearchChange,
  onThumbWidthChange,
  onViewModeChange,
  onSelectAll,
  onPickAll,
  onOpenHotkeys,
  onRefresh,
  onImportBackup,
}: TopbarProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Ctrl+F 聚焦搜索框（仅在无模态弹层遮罩时生效，遵循当前交互层作用域）
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (
          document.querySelector('[role="dialog"]') ||
          document.getElementById('lightbox') ||
          document.getElementById('hotkeySheet') ||
          document.getElementById('ctxMenu')
        ) {
          return;
        }
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <header className="topbar">
      {/* 左：品牌 + 路径 + 统计 */}
      <div className="tbLeft">
        <div className="brand">
          <svg className="brandIcon" width="20" height="20"><use href="#i-aperture" /></svg>
          <span className="brandName">PhotoGrader</span>
        </div>

        <span className="tbDivider" />

        <div className="pathPill">
          <svg className="pi" width="14" height="14"><use href="#i-folder-open" /></svg>
          <span className="pathText" id="rootPath" title={root}>
            {root || '正在启动…'}
          </span>
          <Button variant="ghost" className="pillBtn" id="btnCopyRoot" title="复制图库路径" onClick={onCopyRoot}>
            <svg width="13" height="13"><use href="#i-copy" /></svg>
          </Button>
          <Button variant="ghost" className="pillBtn" id="btnSwitchRoot" title="切换图库路径" onClick={onSwitchRoot}>
            <svg width="13" height="13"><use href="#i-swap" /></svg>
          </Button>
        </div>

        <span className="countPill" id="totalCount">{totalAlive} ITEMS</span>
        {dupGroupsCount > 0 && (
          <span className="countPill dup" id="dupPill">
            <svg width="12" height="12"><use href="#i-duplicate" /></svg>
            <span id="dupPillText">{dupGroupsCount} DUP SETS</span>
          </span>
        )}
      </div>

      {/* 右：搜索 + 缩放 + 工具 */}
      <div className="tbRight">
        <div className="searchWrap">
          <svg className="si" width="14" height="14"><use href="#i-search" /></svg>
          <input
            ref={searchInputRef}
            type="search"
            id="search"
            placeholder="搜索文件名…"
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
          />
          <span className="keyBadge">Ctrl+F</span>
        </div>

        <span className="tbDivider" />

        <div className="sizeWrap">
          <svg className="si" width="14" height="14"><use href="#i-wall" /></svg>
          <input
            type="range"
            id="thumbSize"
            min="120"
            max="320"
            step="20"
            value={thumbWidth}
            onChange={(e) => onThumbWidthChange(Number(e.target.value))}
          />
          <span className="sizeValue" id="sizeValue">{thumbWidth}</span>
        </div>

        <span className="tbDivider" />

        <div className="toolGroup">
          <SegmentedControl
            className="viewModeSegment"
            value={viewMode}
            onValueChange={(val) => onViewModeChange(val as ViewMode)}
            options={[
              {
                value: 'wall',
                id: 'btnViewWall',
                title: '自适应流式图片墙',
                label: <svg width="16" height="16"><use href="#i-wall" /></svg>,
              },
              {
                value: 'grid',
                id: 'btnViewGrid',
                title: '紧凑对齐网格',
                label: <svg width="16" height="16"><use href="#i-grid" /></svg>,
              },
            ]}
          />
          <Button
            variant="secondary"
            className="toolBtn"
            id="btnSelectAll"
            title="全选所有照片 (Ctrl+A)"
            onClick={onSelectAll}
          >
            <svg width="16" height="16"><use href="#i-select-all" /></svg>
          </Button>
          <Button
            variant="secondary"
            className="toolBtn"
            id="btnPickAll"
            title="批量设为留用 (P)"
            onClick={onPickAll}
          >
            <svg width="16" height="16"><use href="#i-flag" /></svg>
          </Button>
          <Button
            variant="secondary"
            className="toolBtn"
            id="btnHotkeys"
            title="快捷键速查"
            onClick={onOpenHotkeys}
          >
            <svg width="16" height="16"><use href="#i-keyboard" /></svg>
          </Button>
          <Button
            variant="secondary"
            className="toolBtn wide"
            id="btnImportBackup"
            title="导入 GPT 生图备份包（提示词写入图片自身）"
            onClick={onImportBackup}
          >
            <svg width="15" height="15"><use href="#i-folder-open" /></svg>
            <span>导入备份</span>
          </Button>
          <Button
            variant="secondary"
            className="toolBtn wide"
            id="btnRefresh"
            title="重新扫描图库"
            onClick={onRefresh}
          >
            <svg width="15" height="15"><use href="#i-refresh" /></svg>
            <span>重新扫描</span>
          </Button>
        </div>
      </div>
    </header>
  );
}
