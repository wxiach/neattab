import { useMemo } from 'react';
import { ArrowRight, CheckCircle2, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Favicon } from '@/components/Favicon';
import {
  NEW_FOLDER_PREFIX,
  type ExternalBookmarkCandidate,
  type FlatFolderOption,
} from '@/lib/batchApply';
import { cn } from '@/lib/cn';

export function ExternalReviewList({
  rows,
  rootId,
  flatFolders,
  hideDuplicates,
  disabled,
  onChangeRow,
}: {
  rows: ExternalBookmarkCandidate[];
  rootId: string;
  flatFolders: FlatFolderOption[];
  hideDuplicates: boolean;
  disabled: boolean;
  onChangeRow: (uid: string, patch: Partial<ExternalBookmarkCandidate>) => void;
}) {
  const visibleRows = useMemo(
    () => (hideDuplicates ? rows.filter((r) => !r.isDuplicate) : rows),
    [rows, hideDuplicates],
  );

  // 收集本次 AI/文件新提出的目录路径，供下拉框统一选择
  const extraNewTargets = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      if (r.draftFolderTarget.startsWith(NEW_FOLDER_PREFIX)) {
        set.add(r.draftFolderTarget);
      }
    }
    return [...set];
  }, [rows]);

  if (visibleRows.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
        <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
        <span>
          {rows.length > 0
            ? `识别到的 ${rows.length} 条链接均已存在于当前收藏夹中（取消勾选「隐藏已存在」可查看）。`
            : '未识别到可导入的书签链接。'}
        </span>
      </div>
    );
  }

  return (
    <div className="divide-y divide-line">
      {visibleRows.map((row) => {
          const isNewFolder = row.draftFolderTarget.startsWith(NEW_FOLDER_PREFIX);
          return (
            <div
              key={row.uid}
              className={cn(
                'grid grid-cols-[20px_minmax(0,1fr)_20px_minmax(0,1.25fr)_32px] items-center gap-3 px-5 py-2.5 transition-colors',
                row.selected ? 'bg-surface' : 'bg-background/50 opacity-60',
              )}
            >
              <Checkbox
                checked={row.selected}
                disabled={disabled}
                onCheckedChange={(checked) => onChangeRow(row.uid, { selected: checked })}
                aria-label={`选择 ${row.draftTitle}`}
              />

              <div className="flex items-center gap-2.5 min-w-0">
                <Favicon url={row.url} fallbackText={row.draftTitle} className="w-6 h-6 p-0.5 text-[11px] shrink-0" />
                <div className="min-w-0 space-y-0.5">
                  <div className="text-[12.5px] text-ink truncate" title={row.originalTitle}>
                    {row.originalTitle}
                  </div>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[11px] font-mono text-ink3 truncate">{row.host}</span>
                    {row.isDuplicate && (
                      <Badge variant="muted" className="shrink-0">
                        已存在于 {row.duplicateInPath}
                      </Badge>
                    )}
                  </div>
                </div>
              </div>

              <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />

              <div className="min-w-0 space-y-1.5">
                <Input
                  value={row.draftTitle}
                  disabled={disabled}
                  onChange={(e) => onChangeRow(row.uid, { draftTitle: e.target.value, selected: true })}
                  className="h-7 text-xs"
                />
                <div className="flex items-center gap-1.5">
                  <Badge variant={isNewFolder ? 'success' : 'info'} className="shrink-0">
                    {isNewFolder ? '新建' : '归入'}
                  </Badge>
                  <NativeSelect
                    aria-label="目标目录"
                    value={row.draftFolderTarget}
                    disabled={disabled}
                    onChange={(e) => onChangeRow(row.uid, { draftFolderTarget: e.target.value, selected: true })}
                    className="h-7 text-xs py-0"
                  >
                    <option value={rootId}>未分组（根目录）</option>
                    {extraNewTargets.map((target) => (
                      <option key={target} value={target}>
                        ＋ 新建：{target.slice(NEW_FOLDER_PREFIX.length)}
                      </option>
                    ))}
                    {flatFolders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.pathLabel}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              </div>

              <div className="flex items-center justify-end">
                {row.draftTitle !== row.originalTitle && (
                  <button
                    type="button"
                    title="恢复原标题"
                    disabled={disabled}
                    onClick={() => onChangeRow(row.uid, { draftTitle: row.originalTitle })}
                    className="inline-flex items-center justify-center w-6 h-6 text-ink3 hover:text-ink hover:bg-hover cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
        );
      })}
    </div>
  );
}
