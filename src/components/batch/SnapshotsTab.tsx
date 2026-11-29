import { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  ChevronDown,
  Copy,
  Download,
  History,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '@/components/ui/menu';
import {
  deleteSnapshot,
  listSnapshots,
  restoreSnapshot,
  saveSnapshot,
  type BookmarkSnapshot,
} from '@/lib/snapshots';
import {
  downloadExportData,
  exportAsMarkdown,
  readRootExportData,
} from '@/lib/transfer';

function formatSnapshotTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `今天 ${hhmm}`;

  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
}

export function SnapshotsTab({
  open,
  rootId,
  favorites,
  busy,
  onBusyChange,
  onRestored,
  onFlash,
}: {
  open: boolean;
  rootId: string;
  favorites: string[];
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRestored: (favorites: string[]) => void;
  onFlash: (msg: string) => void;
}) {
  const [snapshots, setSnapshots] = useState<BookmarkSnapshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [workingId, setWorkingId] = useState('');
  const [confirmId, setConfirmId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listSnapshots();
      setSnapshots(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setConfirmId('');
      setErrorMsg('');
      reload();
    }
  }, [open, reload]);

  useEffect(() => {
    onBusyChange(Boolean(workingId));
  }, [workingId, onBusyChange]);

  const handleSaveNow = async () => {
    setErrorMsg('');
    setWorkingId('__save__');
    try {
      const created = await saveSnapshot(rootId, favorites, '手动存档');
      if (created) {
        await reload();
        onFlash('已保存当前快照');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存快照失败');
    } finally {
      setWorkingId('');
    }
  };

  const handleCopyMarkdown = async (snap?: BookmarkSnapshot) => {
    setErrorMsg('');
    try {
      const data = snap ? snap.data : await readRootExportData(rootId, favorites);
      await navigator.clipboard.writeText(exportAsMarkdown(data));
      onFlash('已复制 Markdown 到剪贴板');
    } catch {
      setErrorMsg('复制失败，请检查剪贴板权限');
    }
  };

  const handleDownload = async (format: 'json' | 'md' | 'html', snap?: BookmarkSnapshot) => {
    setErrorMsg('');
    try {
      const data = snap ? snap.data : await readRootExportData(rootId, favorites);
      downloadExportData(data, format);
      onFlash(`已导出 ${format.toUpperCase()} 文件`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导出失败');
    }
  };

  const handleRestore = async (snap: BookmarkSnapshot) => {
    setErrorMsg('');
    setWorkingId(snap.id);
    setConfirmId('');
    try {
      const res = await restoreSnapshot(rootId, snap, favorites);
      await reload();
      onRestored(res.favorites);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '恢复快照失败');
    } finally {
      setWorkingId('');
    }
  };

  const handleDelete = async (id: string) => {
    const next = await deleteSnapshot(id);
    setSnapshots(next);
    if (confirmId === id) setConfirmId('');
  };

  return (
    <>
      <div className="flex-none flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 bg-background border-b border-line">
        <span className="text-xs text-ink3">整理或覆盖导入前自动留档，本地保留最近 10 份。</span>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button variant="outline" size="sm" disabled={busy} onClick={handleSaveNow}>
            {workingId === '__save__' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Camera className="w-3.5 h-3.5" />
            )}
            保存当前快照
          </Button>

          <Button variant="outline" size="sm" disabled={busy} onClick={() => handleCopyMarkdown()}>
            <Copy className="w-3.5 h-3.5" />
            复制 Markdown
          </Button>

          <Menu>
            <MenuTrigger
              disabled={busy}
              className="inline-flex items-center gap-1.5 h-[30px] px-2.5 border border-line2 bg-surface text-xs font-medium text-ink2 hover:bg-background hover:border-line3 hover:text-ink shadow-[var(--shadow-sm)] cursor-pointer transition-colors disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出文件</span>
              <ChevronDown className="w-3 h-3 text-ink3" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => handleDownload('md')}>Markdown (.md)</MenuItem>
              <MenuItem onClick={() => handleDownload('json')}>JSON (.json)</MenuItem>
              <MenuItem onClick={() => handleDownload('html')}>浏览器 HTML (.html)</MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>

      {errorMsg && (
        <div className="px-5 py-2 border-b border-line bg-background">
          <Badge variant="danger">{errorMsg}</Badge>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin]">
        {loading ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-ink3">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>正在加载…</span>
          </div>
        ) : snapshots.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-2">
            <History className="w-6 h-6 text-ink3 mb-1" />
            <p className="m-0 text-[13.5px] font-medium text-ink">暂无历史快照</p>
            <p className="m-0 text-xs text-ink3">整理或覆盖导入前会自动留档，也可点击上方手动保存。</p>
          </div>
        ) : (
          <div className="divide-y divide-line">
            {snapshots.map((snap) => {
              const isRestoring = workingId === snap.id;
              const isConfirming = confirmId === snap.id;

              return (
                <div
                  key={snap.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 hover:bg-background/60"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-ink">{snap.reason}</span>
                      <span className="text-xs font-mono text-ink3 tabular-nums">
                        {formatSnapshotTime(snap.createdAt)}
                      </span>
                    </div>
                    <div className="text-xs text-ink2 tabular-nums">
                      {snap.stats.folderCount} 个分组 · {snap.stats.itemCount} 条书签
                      {snap.stats.favCount > 0 ? ` · ${snap.stats.favCount} 条星标` : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isConfirming ? (
                      <>
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={busy}
                          onClick={() => handleRestore(snap)}
                        >
                          确认恢复
                        </Button>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => setConfirmId('')}
                        >
                          取消
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          size="xs"
                          disabled={busy}
                          onClick={() => setConfirmId(snap.id)}
                        >
                          {isRestoring ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                          恢复
                        </Button>
                        <button
                          type="button"
                          title="复制为 Markdown"
                          disabled={busy}
                          onClick={() => handleCopyMarkdown(snap)}
                          className="inline-flex items-center justify-center w-7 h-7 text-ink3 hover:bg-hover hover:text-ink cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="下载 JSON 文件"
                          disabled={busy}
                          onClick={() => handleDownload('json', snap)}
                          className="inline-flex items-center justify-center w-7 h-7 text-ink3 hover:bg-hover hover:text-ink cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="删除该快照"
                          disabled={busy}
                          onClick={() => handleDelete(snap.id)}
                          className="inline-flex items-center justify-center w-7 h-7 text-ink3 hover:bg-danger-soft hover:text-danger cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
