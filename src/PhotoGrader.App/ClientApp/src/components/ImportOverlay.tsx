import { ImportJobState } from '../types';

interface ImportOverlayProps {
  job: ImportJobState;
  onClose: () => void;
}

function formatDuration(ms: number): string {
  if (!ms || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${(ms / 60000).toFixed(1)} 分钟`;
}

export function ImportOverlay({ job, onClose }: ImportOverlayProps) {
  const percent = job.done
    ? 100
    : job.stage === '读取清单'
      ? (job.partCount > 0 ? (job.partIndex / job.partCount) * 100 : 0)
      : (job.totalImages > 0 ? Math.min(100, (job.scanned / job.totalImages) * 100) : 0);

  const indeterminate = !job.done && job.totalImages === 0 && job.stage !== '读取清单';
  const partText = job.partCount > 0 ? `第 ${job.partIndex} / ${job.partCount} 卷` : '';
  const summary = job.summary;

  return (
    <div className="importOverlay" id="importOverlay" role="dialog" aria-modal="true">
      <div className={`importCard${job.done ? ' done' : ''}`}>
        {!job.done ? (
          <>
            <div className="importHead">
              <span className="importIcon busy">
                <svg width="26" height="26"><use href="#i-folder-open" /></svg>
              </span>
              <div>
                <h3>正在导入备份包</h3>
                <p>
                  {job.stage || '准备中'}
                  {partText ? ` · ${partText}` : ''}
                </p>
              </div>
            </div>

            <div className={`importBar${indeterminate ? ' indeterminate' : ''}`}>
              <span style={{ width: `${percent}%` }} />
            </div>

            <div className="importStats">
              <div>
                <b>{job.scanned}</b>
                <span>{job.totalImages > 0 ? ` / ${job.totalImages}` : ''} 已扫描</span>
              </div>
              <div>
                <b>{job.imported}</b>
                <span>{job.totalOutputs > 0 ? ` / ${job.totalOutputs}` : ''} 已导入</span>
              </div>
              <div className="importPercent">{Math.round(percent)}%</div>
            </div>

            <p className="importHint">
              只导入任务输出图，参考图与缩略图不保存；提示词会写进图片自身，图片落到图库根下的「导入」目录。
              导入期间请不要关闭软件。
            </p>
          </>
        ) : (
          <>
            <div className="importHead">
              <span className="importIcon ok">
                <svg width="26" height="26"><use href="#i-check" /></svg>
              </span>
              <div>
                <h3>导入完成</h3>
                <p>
                  {summary
                    ? `${summary.destination} · 用时 ${formatDuration(summary.elapsedMs)}`
                    : '已完成'}
                </p>
              </div>
            </div>

            <div className="importGrid">
              <div className="importCell main">
                <b>{summary?.imported ?? job.imported}</b>
                <span>导入图片</span>
              </div>
              <div className="importCell">
                <b>{summary?.skippedReferences ?? 0}</b>
                <span>参考图未导</span>
              </div>
              <div className="importCell">
                <b>{summary?.skippedExisting ?? 0}</b>
                <span>已存在跳过</span>
              </div>
              <div className={`importCell${(summary?.failed ?? 0) > 0 ? ' warn' : ''}`}>
                <b>{summary?.failed ?? 0}</b>
                <span>失败</span>
              </div>
              <div className={`importCell${(summary?.missing ?? 0) > 0 ? ' warn' : ''}`}>
                <b>{summary?.missing ?? 0}</b>
                <span>包内缺失</span>
              </div>
              <div className="importCell">
                <b>{summary?.tasks ?? 0}</b>
                <span>任务</span>
              </div>
            </div>

            {summary?.failed ? (
              <p className="importHint warn">
                有 {summary.failed} 张写入失败，可在「导入」目录的 import-report.json 里看到具体原因。
              </p>
            ) : null}

            <p className="importHint">
              提示词已写进图片自身；双击任意一张，在展示模式的右侧即可看到。
            </p>

            <div className="importActions">
              <button type="button" className="importClose" id="importClose" onClick={onClose}>
                完成
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
