import { formatSize } from '../utils';

interface StatusbarProps {
  statusText: string;
  readyKind: string;
  md5Done: number;
  md5Total: number;
  visibleCount: number;
  selectionCount: number;
  selectionBytes: number;
}

export function Statusbar({
  statusText,
  readyKind,
  md5Done,
  md5Total,
  visibleCount,
  selectionCount,
  selectionBytes,
}: StatusbarProps) {
  const pct = md5Total > 0 ? Math.round((md5Done / md5Total) * 100) : 0;

  return (
    <footer className="statusbar">
      <div className="sbLeft">
        <span className={`readyDot ${readyKind || 'ok'}`} id="readyDot" />
        <span className="sbText" id="statusText">{statusText}</span>
        <span className="sbDivider" />
        <span className="md5Wrap">
          <span className="sbLabel">MD5</span>
          <span className="md5Bar">
            <span className="md5Fill" id="md5Fill" style={{ width: `${pct}%` }} />
          </span>
          <span className="sbValue" id="md5Text">{md5Done} / {md5Total}</span>
        </span>
      </div>
      <div className="sbRight">
        <span className="sbLabel">可见</span>
        <span className="sbValue" id="visibleInfo">{visibleCount}</span>
        <span className="sbDivider" />
        <span className="sbLabel">已选</span>
        <span className="sbValue accent" id="selectionInfo">{selectionCount}</span>
        <span className="sbDivider" />
        <span className="sbValue" id="sizeInfo">
          {selectionCount > 0 ? formatSize(selectionBytes) : '—'}
        </span>
      </div>
    </footer>
  );
}
