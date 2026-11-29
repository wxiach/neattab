import { useEffect, useMemo, useState } from 'react';
import { History, Sparkles, X } from 'lucide-react';
import { Dialog, DialogClose, DialogPopup } from '@/components/ui/dialog';
import { UnifiedOrganizeTab } from '@/components/batch/UnifiedOrganizeTab';
import { SnapshotsTab } from '@/components/batch/SnapshotsTab';
import {
  collectAuditFolders,
  collectFlatFolders,
  collectScopeItems,
} from '@/lib/batchApply';
import type { ImportResult } from '@/lib/transfer';
import type { AiConfig, BookmarkItem, FolderNode } from '@/lib/types';
import { cn } from '@/lib/cn';

export function BatchRenameDialog({
  open,
  onOpenChange,
  ai,
  rootId,
  tops,
  loose,
  favorites,
  currentFolderId,
  onOpenAiSettings,
  onApplied,
  onImported,
  onRestored,
  onFlash,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ai: AiConfig;
  rootId: string;
  tops: FolderNode[];
  loose: BookmarkItem[];
  favorites: string[];
  currentFolderId: string;
  onOpenAiSettings: () => void;
  onApplied: (summary: string) => void;
  onImported: (res: ImportResult) => void;
  onRestored: (nextFavorites: string[]) => void;
  onFlash: (msg: string) => void;
}) {
  const flatFolders = useMemo(() => collectFlatFolders(tops), [tops]);
  const auditFolders = useMemo(() => collectAuditFolders(tops), [tops]);
  const scopes = useMemo(
    () => collectScopeItems(tops, loose, rootId, currentFolderId),
    [tops, loose, rootId, currentFolderId],
  );

  const [tab, setTab] = useState<'organize' | 'snapshots'>('organize');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setTab('organize');
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-[860px] h-[min(640px,calc(100vh-48px))] flex flex-col overflow-hidden">
        {/* 唯一顶栏：与全站弹窗统一的 48px / 14px 标题 */}
        <div className="flex-none flex items-center justify-between gap-4 px-5 h-12 border-b border-line bg-surface">
          <div className="flex items-center gap-3 h-full">
            <span className="text-[14px] font-semibold tracking-[-0.01em] text-ink">智能整理</span>
            <span aria-hidden="true" className="w-px h-3.5 bg-line2" />

            <div className="flex items-center gap-1 h-full">
              <button
                type="button"
                disabled={busy}
                onClick={() => setTab('organize')}
                className={cn(
                  'relative h-full px-2.5 inline-flex items-center gap-1.5 text-[12.5px] cursor-pointer transition-colors disabled:opacity-50',
                  tab === 'organize' ? 'text-ink font-semibold' : 'text-ink2 hover:text-ink',
                )}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>整理</span>
                {tab === 'organize' && (
                  <span className="absolute left-0 right-0 bottom-0 h-0.5 bg-accent" />
                )}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => setTab('snapshots')}
                className={cn(
                  'relative h-full px-2.5 inline-flex items-center gap-1.5 text-[12.5px] cursor-pointer transition-colors disabled:opacity-50',
                  tab === 'snapshots' ? 'text-ink font-semibold' : 'text-ink2 hover:text-ink',
                )}
              >
                <History className="w-3.5 h-3.5" />
                <span>历史快照</span>
                {tab === 'snapshots' && (
                  <span className="absolute left-0 right-0 bottom-0 h-0.5 bg-accent" />
                )}
              </button>
            </div>
          </div>

          <DialogClose
            aria-label="关闭"
            title="关闭（Esc）"
            className="inline-flex items-center justify-center w-7 h-7 border border-transparent text-ink2 hover:bg-background hover:border-line hover:text-ink cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </DialogClose>
        </div>

        {tab === 'organize' ? (
          <UnifiedOrganizeTab
            open={open}
            ai={ai}
            rootId={rootId}
            tops={tops}
            loose={loose}
            favorites={favorites}
            scopes={scopes}
            flatFolders={flatFolders}
            auditFolders={auditFolders}
            busy={busy}
            onBusyChange={setBusy}
            onOpenAiSettings={() => {
              onOpenChange(false);
              onOpenAiSettings();
            }}
            onCancel={() => onOpenChange(false)}
            onApplied={(summary) => {
              onOpenChange(false);
              onApplied(summary);
            }}
            onReplaced={(res) => {
              onOpenChange(false);
              onImported(res);
            }}
          />
        ) : (
          <SnapshotsTab
            open={open}
            rootId={rootId}
            favorites={favorites}
            busy={busy}
            onBusyChange={setBusy}
            onRestored={(nextFavs) => {
              onOpenChange(false);
              onRestored(nextFavs);
            }}
            onFlash={onFlash}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
