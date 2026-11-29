import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Folder,
  FolderPlus,
  Loader2,
  Pencil,
  RotateCcw,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { Favicon } from '@/components/Favicon';
import { ExternalInputArea } from '@/components/batch/ExternalInputArea';
import { ExternalReviewList } from '@/components/batch/ExternalReviewList';
import {
  auditFolderStructure,
  batchSuggestRenames,
  isAiReady,
  parseImportTextWithAi,
  requestDeepSeekPermission,
  type AuditFolderSummary,
  type BatchRenameSuggestion,
  type FolderAuditSuggestion,
} from '@/lib/ai';
import {
  applyBookmarkRenames,
  applyExternalImports,
  applyFolderAudit,
  buildExistingUrlPathMap,
  buildExternalCandidates,
  type ExternalBookmarkCandidate,
  type FlatFolderOption,
  type ScopeOption,
} from '@/lib/batchApply';
import { findNode } from '@/lib/bookmarks';
import {
  applyDuplicateCleanup,
  scanDuplicateBookmarks,
  type DuplicateAction,
  type DuplicateCleanupAction,
  type DuplicateGroup,
} from '@/lib/dedup';
import { saveSnapshot } from '@/lib/snapshots';
import {
  applyImport,
  buildParsedImportFromPathItems,
  detectAndParseImport,
  type DetectedImportFormat,
  type ImportResult,
  type ParsedImportData,
} from '@/lib/transfer';
import type { AiConfig, BookmarkItem, FolderNode } from '@/lib/types';
import { cn } from '@/lib/cn';

type SourceMode = 'existing' | 'external';
type ResultCategory = 'bookmarks' | 'folders' | 'duplicates';

interface EditableRenameRow extends BatchRenameSuggestion {
  selected: boolean;
  draftTitle: string;
  draftFolderId: string;
  editingTitle?: boolean;
  editingFolder?: boolean;
}

interface SelectableAuditRow extends FolderAuditSuggestion {
  selected: boolean;
}

interface DupEntryChoice {
  selected: boolean;
  action: DuplicateAction;
}

interface DupGroupState {
  group: DuplicateGroup;
  keepId: string;
  choices: Record<string, DupEntryChoice>;
}

const AUDIT_BADGE: Record<
  FolderAuditSuggestion['type'],
  { label: string; variant: 'warning' | 'danger' | 'info' | 'success' }
> = {
  merge: { label: '合并', variant: 'warning' },
  delete_empty: { label: '删空目录', variant: 'danger' },
  rename: { label: '目录改名', variant: 'info' },
  create: { label: '新建拆分', variant: 'success' },
};

function buildInitialDupStates(groups: DuplicateGroup[]): DupGroupState[] {
  return groups.map((group) => {
    const choices: Record<string, DupEntryChoice> = {};
    for (const entry of group.entries) {
      if (entry.id === group.defaultKeepId) continue;
      choices[entry.id] = { selected: true, action: 'delete' };
    }
    return { group, keepId: group.defaultKeepId, choices };
  });
}

function indexBookmarksByFolder(tops: FolderNode[]): {
  byFolder: Map<string, BookmarkItem[]>;
  byId: Map<string, BookmarkItem>;
} {
  const byFolder = new Map<string, BookmarkItem[]>();
  const byId = new Map<string, BookmarkItem>();

  const walk = (folder: FolderNode): BookmarkItem[] => {
    const list: BookmarkItem[] = [...folder.items];
    for (const it of folder.items) byId.set(it.id, it);
    for (const child of folder.children) list.push(...walk(child));
    byFolder.set(folder.id, list);
    return list;
  };

  for (const top of tops) walk(top);
  return { byFolder, byId };
}

function formatShortDate(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function AffectedBookmarkList({ items, emptyText }: { items: BookmarkItem[]; emptyText?: string }) {
  if (items.length === 0) {
    return emptyText ? <div className="text-[11.5px] text-ink3">{emptyText}</div> : null;
  }
  const preview = items.slice(0, 6);
  const rest = items.length - preview.length;

  return (
    <div className="mt-2 pl-3 border-l-2 border-line2 space-y-1">
      {preview.map((it) => (
        <div key={it.id} className="flex items-center gap-2 min-w-0 text-xs">
          <Favicon url={it.url} fallbackText={it.title} className="w-4 h-4 p-0 text-[9px] shrink-0" />
          <span className="text-ink2 truncate">{it.title}</span>
          <span className="text-[11px] font-mono text-ink3 truncate shrink-0 max-w-[140px]">
            {it.host}
          </span>
        </div>
      ))}
      {rest > 0 && <div className="text-[11px] text-ink3">其余 {rest} 条书签将一并移入…</div>}
    </div>
  );
}

export function UnifiedOrganizeTab({
  open,
  ai,
  rootId,
  tops,
  loose,
  favorites,
  scopes,
  flatFolders,
  auditFolders,
  busy,
  onBusyChange,
  onOpenAiSettings,
  onCancel,
  onApplied,
  onReplaced,
}: {
  open: boolean;
  ai: AiConfig;
  rootId: string;
  tops: FolderNode[];
  loose: BookmarkItem[];
  favorites: string[];
  scopes: ScopeOption[];
  flatFolders: FlatFolderOption[];
  auditFolders: AuditFolderSummary[];
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onOpenAiSettings: () => void;
  onCancel: () => void;
  onApplied: (summary: string) => void;
  onReplaced: (res: ImportResult) => void;
}) {
  const defaultScopeId = useMemo(
    () => scopes.find((s) => s.id === '__all__')?.id || scopes[0]?.id || '__all__',
    [scopes],
  );
  const { byFolder: folderItemsMap, byId: bookmarkById } = useMemo(
    () => indexBookmarksByFolder(tops),
    [tops],
  );
  const existingUrlsMap = useMemo(() => buildExistingUrlPathMap(tops, loose), [tops, loose]);
  const folderPathById = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of flatFolders) map.set(f.id, f.pathLabel);
    return map;
  }, [flatFolders]);
  const existingFolderLabels = useMemo(() => flatFolders.map((f) => f.pathLabel), [flatFolders]);

  // 共享流水线状态
  const [source, setSource] = useState<SourceMode>('existing');
  const [scopeId, setScopeId] = useState(defaultScopeId);
  const [phase, setPhase] = useState<'idle' | 'running' | 'review' | 'applying'>('idle');
  const [stageText, setStageText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // 来源 A：已有书签整理状态
  const [activeCat, setActiveCat] = useState<ResultCategory>('bookmarks');
  const [dupStates, setDupStates] = useState<DupGroupState[]>([]);
  const [auditRows, setAuditRows] = useState<SelectableAuditRow[]>([]);
  const [renameRows, setRenameRows] = useState<EditableRenameRow[]>([]);
  const [onlyChanged, setOnlyChanged] = useState(true);

  // 来源 B：外部内容整理状态
  const [extRawText, setExtRawText] = useState('');
  const [extFileMeta, setExtFileMeta] = useState<{ name: string; size: number } | null>(null);
  const [extFormat, setExtFormat] = useState<DetectedImportFormat | null>(null);
  const [extRawParsed, setExtRawParsed] = useState<ParsedImportData | null>(null);
  const [extRows, setExtRows] = useState<ExternalBookmarkCandidate[]>([]);
  const [extHideDups, setExtHideDups] = useState(true);
  const [extWriteMode, setExtWriteMode] = useState<'merge' | 'replace'>('merge');

  const abortRef = useRef<AbortController | null>(null);
  const aiReady = isAiReady(ai);

  const liveExtProbe = useMemo(
    () => (extRawText.trim() ? detectAndParseImport(extRawText) : null),
    [extRawText],
  );

  const defaultScopeIdRef = useRef(defaultScopeId);
  defaultScopeIdRef.current = defaultScopeId;

  useEffect(() => {
    if (open) {
      setSource('existing');
      setScopeId(defaultScopeIdRef.current);
      setPhase('idle');
      setStageText('');
      setErrorMsg('');
      setActiveCat('bookmarks');
      setDupStates([]);
      setAuditRows([]);
      setRenameRows([]);
      setOnlyChanged(true);
      setExtRawText('');
      setExtFileMeta(null);
      setExtFormat(null);
      setExtRawParsed(null);
      setExtRows([]);
      setExtHideDups(true);
      setExtWriteMode('merge');
    } else {
      abortRef.current?.abort();
      abortRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    onBusyChange(phase === 'running' || phase === 'applying');
  }, [phase, onBusyChange]);

  const activeScope = scopes.find((s) => s.id === scopeId) || scopes[0];

  const isRenameModified = (r: EditableRenameRow) =>
    r.draftTitle.trim() !== r.originalTitle || r.draftFolderId !== r.originalFolderId;

  const visibleRenameRows = useMemo(
    () => (onlyChanged ? renameRows.filter((r) => isRenameModified(r) || r.changed) : renameRows),
    [renameRows, onlyChanged],
  );

  const existingCounts = useMemo(() => {
    let dupTotal = 0;
    let dupSelected = 0;
    for (const st of dupStates) {
      for (const entry of st.group.entries) {
        if (entry.id === st.keepId) continue;
        dupTotal += 1;
        if (st.choices[entry.id]?.selected) dupSelected += 1;
      }
    }

    const auditTotal = auditRows.length;
    const auditSelected = auditRows.filter((r) => r.selected).length;
    const renameChanged = renameRows.filter((r) => isRenameModified(r) || r.changed).length;
    const renameSelected = renameRows.filter(
      (r) => r.selected && r.draftTitle.trim() && isRenameModified(r),
    ).length;

    return {
      dupTotal,
      dupSelected,
      auditTotal,
      auditSelected,
      renameChanged,
      renameSelected,
      totalSelected: dupSelected + auditSelected + renameSelected,
    };
  }, [dupStates, auditRows, renameRows]);

  const extCounts = useMemo(() => {
    const total = extRows.length;
    const dupCount = extRows.filter((r) => r.isDuplicate).length;
    const newCount = total - dupCount;
    const selected = extRows.filter((r) => r.selected && r.draftTitle.trim()).length;
    const visible = extHideDups ? extRows.filter((r) => !r.isDuplicate) : extRows;
    const allVisibleSelected = visible.length > 0 && visible.every((r) => r.selected);
    return { total, dupCount, newCount, selected, visibleCount: visible.length, allVisibleSelected };
  }, [extRows, extHideDups]);

  const handleSwitchSource = (next: SourceMode) => {
    if (busy || next === source) return;
    setSource(next);
    setPhase('idle');
    setErrorMsg('');
    setStageText('');
  };

  /** 入口 1：整理已有书签（重复扫描 + 目录体检 + 命名归类一体） */
  const runExistingOrganize = async (ac: AbortController) => {
    if (!activeScope) return;
    setDupStates([]);
    setAuditRows([]);
    setRenameRows([]);

    let foundDup = 0;
    let foundAudit = 0;
    let foundRename = 0;

    setStageText('正在扫描重复书签…');
    if (typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function') {
      const [treeRoot] = await chrome.bookmarks.getTree();
      const rootNode = findNode(treeRoot, rootId) || treeRoot?.children?.[0];
      if (rootNode) {
        const dupRes = scanDuplicateBookmarks(rootNode);
        const scopeUrlSet = new Set(activeScope.items.map((it) => it.url));
        const filteredGroups =
          activeScope.id === '__all__'
            ? dupRes.groups
            : dupRes.groups.filter((g) => scopeUrlSet.has(g.url));
        foundDup = filteredGroups.length;
        setDupStates(buildInitialDupStates(filteredGroups));
        if (foundDup > 0 && !aiReady) setActiveCat('duplicates');
      }
    }

    if (!aiReady) {
      setPhase('review');
      return;
    }

    const granted = await requestDeepSeekPermission();
    if (!granted) {
      setErrorMsg('未授予模型接口权限，本次仅完成本地重复书签扫描。');
      setPhase('review');
      return;
    }

    if (activeScope.id === '__all__' && auditFolders.length > 0) {
      setStageText('正在分析目录结构…');
      const auditRes = await auditFolderStructure({
        ai,
        rootId,
        folders: auditFolders,
        signal: ac.signal,
      });
      foundAudit = auditRes.suggestions.length;
      setAuditRows(auditRes.suggestions.map((s) => ({ ...s, selected: true })));
      if (foundAudit > 0) setActiveCat('folders');
    }

    if (activeScope.items.length > 0) {
      setStageText(`正在分析书签命名与归类 0 / ${activeScope.items.length}…`);
      await batchSuggestRenames({
        ai,
        items: activeScope.items,
        includeCategory: flatFolders.length > 0,
        folders: flatFolders,
        batchSize: 15,
        signal: ac.signal,
        onProgress: (done, total, batch) => {
          setStageText(`正在分析书签命名与归类 ${done} / ${total}…`);
          foundRename += batch.filter((b) => b.changed).length;
          setRenameRows((prev) => [
            ...prev,
            ...batch.map((item) => ({
              ...item,
              selected: item.changed,
              draftTitle: item.suggestedTitle,
              draftFolderId: item.suggestedFolderId,
            })),
          ]);
        },
      });
    }

    if (foundRename > 0) setActiveCat('bookmarks');
    else if (foundAudit > 0) setActiveCat('folders');
    else if (foundDup > 0) setActiveCat('duplicates');

    setPhase('review');
  };

  /** 入口 2：整理外部导入内容（自动识别格式 + AI 命名归类 + 自动比对已有书签去重） */
  const runExternalOrganize = async (ac: AbortController) => {
    const trimmed = extRawText.trim();
    if (!trimmed) return;

    setExtRows([]);
    setExtRawParsed(null);
    setExtWriteMode('merge');
    setStageText('正在识别内容格式…');

    const detected = detectAndParseImport(trimmed);
    setExtFormat(detected.format);

    let parsedData: ParsedImportData | null = null;

    // 自由文本或无目录结构的纯链接清单：优先用 AI 自动提取、起名并归入现有目录
    const shouldUseAi =
      aiReady &&
      (detected.format === 'freetext' ||
        (detected.format === 'markdown' && detected.result.ok && detected.result.data.folders.length === 0));

    if (shouldUseAi) {
      const granted = await requestDeepSeekPermission();
      if (granted) {
        setStageText('AI 正在提取链接并匹配你的现有目录…');
        const aiItems = await parseImportTextWithAi({
          ai,
          rawText: trimmed,
          existingFolders: existingFolderLabels,
          signal: ac.signal,
        });
        const built = buildParsedImportFromPathItems(aiItems);
        if (built.ok) parsedData = built.data;
      }
    }

    if (!parsedData) {
      if (!detected.result.ok) {
        setErrorMsg(detected.result.error);
        setPhase('idle');
        return;
      }
      parsedData = detected.result.data;
    }

    const candidates = buildExternalCandidates(parsedData, rootId, flatFolders, existingUrlsMap);
    if (candidates.length === 0) {
      setErrorMsg('未识别到有效的 http/https 书签链接');
      setPhase('idle');
      return;
    }

    setExtRawParsed(parsedData);
    setExtRows(candidates);
    setExtHideDups(candidates.some((c) => !c.isDuplicate));
    setPhase('review');
  };

  const handleStart = async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setErrorMsg('');
    setPhase('running');

    try {
      if (source === 'existing') await runExistingOrganize(ac);
      else await runExternalOrganize(ac);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setPhase(source === 'external' ? 'idle' : 'review');
      } else {
        setErrorMsg(err instanceof Error ? err.message : '分析过程出错');
        setPhase(source === 'external' ? 'idle' : 'review');
      }
    } finally {
      abortRef.current = null;
      setStageText('');
    }
  };

  const handleApply = async () => {
    if (phase === 'applying') return;

    setPhase('applying');
    setErrorMsg('');

    try {
      if (source === 'external') {
        if (extWriteMode === 'replace' && extRawParsed) {
          await saveSnapshot(rootId, favorites, '外部备份替换前');
          const res = await applyImport(rootId, extRawParsed, 'replace', favorites, true);
          onReplaced(res);
          return;
        }

        const chosen = extRows.filter((r) => r.selected && r.draftTitle.trim());
        if (chosen.length === 0) {
          setPhase('review');
          return;
        }
        await saveSnapshot(rootId, favorites, '外部导入整理前');
        const count = await applyExternalImports(
          rootId,
          chosen.map((r) => ({ title: r.draftTitle, url: r.url, folderTarget: r.draftFolderTarget })),
          flatFolders,
        );
        onApplied(`已整理并导入 ${count} 条书签（已存历史快照）`);
        return;
      }

      if (existingCounts.totalSelected === 0) {
        setPhase('review');
        return;
      }

      await saveSnapshot(rootId, favorites, '智能整理前');
      const summaryParts: string[] = [];
      const removedIds = new Set<string>();

      const dupActions: DuplicateCleanupAction[] = [];
      for (const st of dupStates) {
        for (const entry of st.group.entries) {
          if (entry.id === st.keepId) continue;
          const choice = st.choices[entry.id];
          if (!choice?.selected) continue;
          dupActions.push({ id: entry.id, url: entry.url, action: choice.action });
          if (choice.action === 'delete') removedIds.add(entry.id);
        }
      }
      if (dupActions.length > 0) {
        const res = await applyDuplicateCleanup(rootId, dupActions);
        if (res.deleted > 0) summaryParts.push(`清理 ${res.deleted} 条重复`);
        if (res.movedToFav > 0) summaryParts.push(`移回 ${res.movedToFav} 条收藏`);
      }

      const renameChanges = renameRows
        .filter((r) => r.selected && r.draftTitle.trim() && isRenameModified(r))
        .map((r) => ({
          id: r.id,
          url: r.url,
          originalTitle: r.originalTitle,
          nextTitle: r.draftTitle,
          originalFolderId: r.originalFolderId,
          nextFolderId: r.draftFolderId,
        }));
      if (renameChanges.length > 0) {
        const ok = await applyBookmarkRenames(rootId, renameChanges, true, removedIds);
        if (ok > 0) summaryParts.push(`优化 ${ok} 条书签`);
      }

      const selectedAudit = auditRows.filter((r) => r.selected);
      if (selectedAudit.length > 0) {
        const ok = await applyFolderAudit(rootId, selectedAudit, favorites, true);
        if (ok > 0) summaryParts.push(`调整 ${ok} 项目录`);
      }

      onApplied(summaryParts.length > 0 ? `已${summaryParts.join('，')}（已存历史快照）` : '已完成整理');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '部分写入失败，可在「历史快照」中还原');
      setPhase('review');
    }
  };

  // 已有书签分类全选
  const isCurrentCatAllSelected = (() => {
    if (activeCat === 'bookmarks') {
      return visibleRenameRows.length > 0 && visibleRenameRows.every((r) => r.selected);
    }
    if (activeCat === 'folders') {
      return auditRows.length > 0 && auditRows.every((r) => r.selected);
    }
    return existingCounts.dupTotal > 0 && existingCounts.dupSelected === existingCounts.dupTotal;
  })();

  const handleToggleCurrentCatAll = () => {
    const next = !isCurrentCatAllSelected;
    if (activeCat === 'bookmarks') {
      const visIds = new Set(visibleRenameRows.map((r) => r.id));
      setRenameRows((prev) => prev.map((r) => (visIds.has(r.id) ? { ...r, selected: next } : r)));
      return;
    }
    if (activeCat === 'folders') {
      setAuditRows((prev) => prev.map((r) => ({ ...r, selected: next })));
      return;
    }
    setDupStates((prev) =>
      prev.map((st) => {
        const nextChoices: Record<string, DupEntryChoice> = {};
        for (const [id, c] of Object.entries(st.choices)) {
          nextChoices[id] = { ...c, selected: next };
        }
        return { ...st, choices: nextChoices };
      }),
    );
  };

  const handleSetDupKeep = (groupKey: string, nextKeepId: string) => {
    setDupStates((prev) =>
      prev.map((st) => {
        if (st.group.key !== groupKey || st.keepId === nextKeepId) return st;
        const oldKeepId = st.keepId;
        const oldChoice = st.choices[nextKeepId];
        const nextChoices: Record<string, DupEntryChoice> = { ...st.choices };
        delete nextChoices[nextKeepId];
        nextChoices[oldKeepId] = {
          selected: true,
          action: oldChoice?.action === 'restore_favorite' ? 'restore_favorite' : 'delete',
        };
        return { ...st, keepId: nextKeepId, choices: nextChoices };
      }),
    );
  };

  const handleToggleDupEntry = (groupKey: string, entryId: string, selected: boolean) => {
    setDupStates((prev) =>
      prev.map((st) => {
        if (st.group.key !== groupKey) return st;
        const cur = st.choices[entryId];
        if (!cur) return st;
        return { ...st, choices: { ...st.choices, [entryId]: { ...cur, selected } } };
      }),
    );
  };

  const handleChangeDupAction = (groupKey: string, entryId: string, action: DuplicateAction) => {
    setDupStates((prev) =>
      prev.map((st) => {
        if (st.group.key !== groupKey) return st;
        const nextChoices: Record<string, DupEntryChoice> = {};
        for (const [id, c] of Object.entries(st.choices)) {
          if (id === entryId) {
            nextChoices[id] = { selected: true, action };
          } else if (action === 'restore_favorite' && c.action === 'restore_favorite') {
            nextChoices[id] = { ...c, action: 'delete' };
          } else {
            nextChoices[id] = c;
          }
        }
        return { ...st, choices: nextChoices };
      }),
    );
  };

  const showExistingCategoryBar =
    source === 'existing' &&
    (phase === 'review' || dupStates.length > 0 || auditRows.length > 0 || renameRows.length > 0);

  const showExternalSubBar = source === 'external' && phase === 'review' && extRows.length > 0;

  const canStart =
    source === 'existing' ? Boolean(activeScope) : Boolean(extRawText.trim());

  const canApply =
    source === 'existing'
      ? existingCounts.totalSelected > 0
      : extWriteMode === 'replace'
        ? Boolean(extRawParsed)
        : extCounts.selected > 0;

  const allowFullReplace =
    source === 'external' && (extFormat === 'json' || extFormat === 'html') && Boolean(extRawParsed);

  const currentCatHasItems =
    (activeCat === 'bookmarks' && visibleRenameRows.length > 0) ||
    (activeCat === 'folders' && auditRows.length > 0) ||
    (activeCat === 'duplicates' && dupStates.length > 0);

  const renderMainBody = () => {
    if (source === 'external') {
      if (phase === 'running') {
        return (
          <div className="h-full flex flex-col items-center justify-center p-8 gap-2 text-xs text-ink2">
            <Loader2 className="w-5 h-5 animate-spin text-accent" />
            <span>{stageText || '正在解析外部书签…'}</span>
          </div>
        );
      }
      return (
        <ExternalReviewList
          rows={extRows}
          rootId={rootId}
          flatFolders={flatFolders}
          hideDuplicates={extHideDups}
          disabled={phase === 'applying' || extWriteMode === 'replace'}
          onChangeRow={(uid, patch) =>
            setExtRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)))
          }
        />
      );
    }

    if (activeCat === 'folders') {
      if (auditRows.length === 0) {
        return (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
            <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
            <span>当前目录结构很清晰，没有需要合并、改名或清理的目录。</span>
          </div>
        );
      }
      return (
        <div className="divide-y divide-line">
          {auditRows.map((row) => {
            const badge = AUDIT_BADGE[row.type];
            const movedItems =
              row.type === 'merge' && row.sourceId
                ? folderItemsMap.get(row.sourceId) || []
                : row.type === 'create' && row.moveBookmarkIds?.length
                  ? row.moveBookmarkIds
                      .map((id) => bookmarkById.get(id))
                      .filter((x): x is BookmarkItem => Boolean(x))
                  : [];

            return (
              <div
                key={row.uid}
                className={cn(
                  'flex items-start gap-3 px-5 py-3.5 transition-colors',
                  row.selected ? 'bg-surface' : 'bg-background/60 opacity-60',
                )}
              >
                <Checkbox
                  checked={row.selected}
                  disabled={phase === 'applying'}
                  onCheckedChange={(checked) =>
                    setAuditRows((prev) =>
                      prev.map((x) => (x.uid === row.uid ? { ...x, selected: checked } : x)),
                    )
                  }
                  className="mt-0.5"
                />

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={badge.variant}>{badge.label}</Badge>

                    {row.type === 'merge' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px] min-w-0">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-danger-soft text-danger line-through">
                          <Folder className="w-3.5 h-3.5 shrink-0" />
                          {row.sourcePath}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-accent-soft text-ink font-semibold">
                          <Folder className="w-3.5 h-3.5 text-accent shrink-0" />
                          {row.targetPath}
                        </span>
                      </div>
                    )}

                    {row.type === 'delete_empty' && (
                      <span className="inline-flex items-center gap-1.5 text-[13px] px-2 py-0.5 bg-danger-soft text-danger line-through">
                        <Folder className="w-3.5 h-3.5 shrink-0" />
                        {row.folderPath}
                      </span>
                    )}

                    {row.type === 'rename' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px]">
                        <span className="text-ink3 line-through">{row.folderPath}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />
                        <span className="px-2 py-0.5 bg-accent-soft text-ink font-semibold">
                          {row.newName}
                        </span>
                      </div>
                    )}

                    {row.type === 'create' && (
                      <span className="inline-flex items-center gap-1.5 text-[13px] px-2 py-0.5 bg-emerald-soft text-ink font-semibold">
                        <FolderPlus className="w-3.5 h-3.5 text-emerald shrink-0" />
                        {row.parentPath} / {row.newName}
                      </span>
                    )}

                    <span className="text-[11.5px] text-ink3 ml-auto">{row.reason}</span>
                  </div>

                  {row.type === 'merge' && (
                    <AffectedBookmarkList
                      items={movedItems}
                      emptyText="该目录下暂无书签，将直接移除空目录"
                    />
                  )}
                  {row.type === 'create' && movedItems.length > 0 && (
                    <AffectedBookmarkList items={movedItems} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    if (activeCat === 'bookmarks') {
      if (visibleRenameRows.length === 0) {
        return (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
            <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
            <span>
              {phase === 'running'
                ? '正在分析书签名称与分类…'
                : renameRows.length > 0
                  ? `这 ${renameRows.length} 条书签的名称与分类都很整齐。`
                  : '暂无书签命名或归类建议。'}
            </span>
          </div>
        );
      }
      return (
        <div className="divide-y divide-line">
          {visibleRenameRows.map((row) => {
              const titleMod = row.draftTitle.trim() !== row.originalTitle;
              const folderMod = row.draftFolderId !== row.originalFolderId;
              const isMod = titleMod || folderMod;
              const nextFolderLabel =
                row.draftFolderId === rootId
                  ? '未分组'
                  : folderPathById.get(row.draftFolderId) || row.originalFolderPath;

              return (
                <div
                  key={row.id}
                  className={cn(
                    'grid grid-cols-[20px_minmax(0,1fr)_20px_minmax(0,1.25fr)_32px] items-center gap-3 px-5 py-2.5 transition-colors',
                    row.selected ? 'bg-surface' : 'bg-background/50 opacity-60',
                  )}
                >
                  <Checkbox
                    checked={row.selected}
                    disabled={phase === 'applying'}
                    onCheckedChange={(checked) =>
                      setRenameRows((prev) =>
                        prev.map((x) => (x.id === row.id ? { ...x, selected: checked } : x)),
                      )
                    }
                    aria-label={`选择 ${row.originalTitle}`}
                  />

                  <div className="flex items-center gap-2.5 min-w-0">
                    <Favicon url={row.url} fallbackText={row.originalTitle} className="w-6 h-6 p-0.5 text-[11px] shrink-0" />
                    <div className="min-w-0">
                      <div
                        className={cn(
                          'text-[12.5px] truncate',
                          titleMod ? 'text-ink3 line-through' : 'text-ink',
                        )}
                        title={row.originalTitle}
                      >
                        {row.originalTitle}
                      </div>
                      <div
                        className={cn('text-[11px] truncate text-ink3', folderMod && 'line-through')}
                        title={row.originalFolderPath}
                      >
                        {row.originalFolderPath}
                      </div>
                    </div>
                  </div>

                  <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />

                  <div className="min-w-0 space-y-1.5">
                    {titleMod || row.editingTitle ? (
                      <div className="flex items-center gap-1.5">
                        <Badge variant="info" className="shrink-0">
                          改名
                        </Badge>
                        <Input
                          value={row.draftTitle}
                          disabled={phase === 'applying'}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRenameRows((prev) =>
                              prev.map((x) =>
                                x.id === row.id
                                  ? {
                                      ...x,
                                      draftTitle: val,
                                      selected:
                                        val.trim() !== x.originalTitle ||
                                        x.draftFolderId !== x.originalFolderId,
                                    }
                                  : x,
                              ),
                            );
                          }}
                          className="h-7 text-xs border-accent-line"
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={phase === 'applying'}
                        onClick={() =>
                          setRenameRows((prev) =>
                            prev.map((x) => (x.id === row.id ? { ...x, editingTitle: true } : x)),
                          )
                        }
                        className="inline-flex items-center gap-1.5 text-xs text-ink3 hover:text-ink cursor-pointer"
                      >
                        <span>名称不变</span>
                        <Pencil className="w-3 h-3 opacity-60" />
                      </button>
                    )}

                    {folderMod || row.editingFolder ? (
                      <div className="flex items-center gap-1.5">
                        <Badge variant="warning" className="shrink-0">
                          移至
                        </Badge>
                        {flatFolders.length > 0 ? (
                          <NativeSelect
                            aria-label="目标分组"
                            value={row.draftFolderId}
                            disabled={phase === 'applying'}
                            onChange={(e) => {
                              const fid = e.target.value;
                              setRenameRows((prev) =>
                                prev.map((x) =>
                                  x.id === row.id
                                    ? {
                                        ...x,
                                        draftFolderId: fid,
                                        selected:
                                          x.draftTitle.trim() !== x.originalTitle ||
                                          fid !== x.originalFolderId,
                                      }
                                    : x,
                                ),
                              );
                            }}
                            className="h-7 text-xs py-0 border-amber-line"
                          >
                            {row.originalFolderId === rootId && (
                              <option value={rootId}>未分组（保持原位）</option>
                            )}
                            {flatFolders.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.pathLabel}
                              </option>
                            ))}
                          </NativeSelect>
                        ) : (
                          <span className="text-xs text-ink">{nextFolderLabel}</span>
                        )}
                      </div>
                    ) : (
                      flatFolders.length > 0 && (
                        <button
                          type="button"
                          disabled={phase === 'applying'}
                          onClick={() =>
                            setRenameRows((prev) =>
                              prev.map((x) => (x.id === row.id ? { ...x, editingFolder: true } : x)),
                            )
                          }
                          className="inline-flex items-center gap-1.5 text-[11.5px] text-ink3 hover:text-ink cursor-pointer"
                        >
                          <span>目录不变</span>
                          <Pencil className="w-3 h-3 opacity-60" />
                        </button>
                      )
                    )}
                  </div>

                  <div className="flex items-center justify-end">
                    {isMod && (
                      <button
                        type="button"
                        title="还原该条"
                        disabled={phase === 'applying'}
                        onClick={() =>
                          setRenameRows((prev) =>
                            prev.map((x) =>
                              x.id === row.id
                                ? {
                                    ...x,
                                    draftTitle: x.originalTitle,
                                    draftFolderId: x.originalFolderId,
                                    editingTitle: false,
                                    editingFolder: false,
                                    selected: false,
                                  }
                                : x,
                            ),
                          )
                        }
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

    if (dupStates.length === 0) {
      return (
        <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
          <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
          <span>未发现重复书签。</span>
        </div>
      );
    }

    return (
      <div className="divide-y divide-line">
        {dupStates.map((st) => {
          const canRestoreToFav = st.group.scope === 'folder' && !st.group.inRoot;
          return (
            <div key={st.group.key} className="px-5 py-3 space-y-2">
              <div className="flex items-center gap-2 min-w-0">
                <Favicon
                  url={st.group.url}
                  fallbackText={st.group.entries[0]?.title || st.group.host}
                  className="w-5 h-5 p-0.5 text-[10px]"
                />
                <span className="text-[12.5px] font-medium text-ink truncate">
                  {st.group.entries[0]?.title || st.group.host}
                </span>
                <span className="text-[11px] font-mono text-ink3 truncate">{st.group.host}</span>
              </div>

              <div className="space-y-1 pl-7">
                {st.group.entries.map((entry) => {
                  const isKeep = entry.id === st.keepId;
                  const choice = st.choices[entry.id];
                  return (
                    <div
                      key={entry.id}
                      className={cn(
                        'flex items-center justify-between gap-2 px-2.5 py-1.5 border border-line text-xs',
                        isKeep ? 'bg-surface' : choice?.selected ? 'bg-background' : 'bg-background opacity-55',
                      )}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {isKeep ? (
                          <Badge variant="success">保留</Badge>
                        ) : (
                          <Checkbox
                            checked={Boolean(choice?.selected)}
                            disabled={phase === 'applying'}
                            onCheckedChange={(checked) => handleToggleDupEntry(st.group.key, entry.id, checked)}
                            aria-label={`处理 ${entry.title}`}
                          />
                        )}
                        <span className="text-ink2 truncate" title={entry.folderPath}>
                          {entry.folderPath}
                        </span>
                        <span className="text-ink3 truncate" title={entry.title}>
                          · {entry.title}
                        </span>
                        {entry.dateAdded > 0 && (
                          <span className="text-[11px] font-mono text-ink3 shrink-0 tabular-nums">
                            {formatShortDate(entry.dateAdded)}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!isKeep && (
                          <>
                            <button
                              type="button"
                              disabled={phase === 'applying'}
                              onClick={() => handleSetDupKeep(st.group.key, entry.id)}
                              className="px-1.5 py-0.5 text-[11px] text-ink3 hover:text-ink hover:bg-hover cursor-pointer"
                            >
                              改为保留
                            </button>
                            {canRestoreToFav ? (
                              <>
                                <button
                                  type="button"
                                  disabled={phase === 'applying'}
                                  onClick={() => handleChangeDupAction(st.group.key, entry.id, 'restore_favorite')}
                                  className={cn(
                                    'inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] border cursor-pointer',
                                    choice?.action === 'restore_favorite'
                                      ? 'border-amber-line bg-amber-soft text-amber'
                                      : 'border-transparent text-ink3 hover:text-ink hover:bg-hover',
                                  )}
                                >
                                  <Star className="w-3 h-3" />
                                  移回收藏
                                </button>
                                <button
                                  type="button"
                                  disabled={phase === 'applying'}
                                  onClick={() => handleChangeDupAction(st.group.key, entry.id, 'delete')}
                                  className={cn(
                                    'inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] border cursor-pointer',
                                    choice?.action !== 'restore_favorite'
                                      ? 'border-danger-line bg-danger-soft text-danger'
                                      : 'border-transparent text-ink3 hover:text-ink hover:bg-hover',
                                  )}
                                >
                                  <Trash2 className="w-3 h-3" />
                                  删除
                                </button>
                              </>
                            ) : (
                              choice?.selected && <Badge variant="danger">将删除</Badge>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  // 初始态：精致紧凑操作栏（所有控件统一 28px / h-7）+ 舒展内容区
  if (phase === 'idle') {
    return (
      <>
        <div className="flex-none flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 bg-background border-b border-line">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            <Segmented<SourceMode>
              aria-label="选择整理来源"
              size="sm"
              value={source}
              options={[
                { value: 'existing', label: '已有书签' },
                { value: 'external', label: '外部内容' },
              ]}
              onChange={handleSwitchSource}
            />

            {source === 'existing' && (
              <div className="w-[228px] max-sm:flex-1 shrink-0">
                <NativeSelect
                  aria-label="选择整理范围"
                  value={scopeId}
                  onChange={(e) => setScopeId(e.target.value)}
                  className="h-[30px] text-xs py-0"
                >
                  {scopes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}

            {!aiReady && (
              <button
                type="button"
                onClick={onOpenAiSettings}
                className="text-xs text-accent hover:underline cursor-pointer"
              >
                未启用 AI · 去配置
              </button>
            )}
          </div>

          <Button size="sm" disabled={!canStart} onClick={handleStart}>
            <Sparkles className="w-3.5 h-3.5" />
            开始整理
          </Button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin]">
          {source === 'existing' ? (
            <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-2">
              <Sparkles className="w-5 h-5 text-accent mb-1" />
              <p className="m-0 text-[13px] font-medium text-ink">
                一次性整理书签命名与归类、目录结构与重复项
              </p>
              <p className="m-0 max-w-[420px] text-xs leading-relaxed text-ink3">
                选择整理范围后点击右上角「开始整理」，逐项核对后再写入；执行前自动保存历史快照。
              </p>
              {errorMsg && <Badge variant="danger" className="mt-2">{errorMsg}</Badge>}
            </div>
          ) : (
            <ExternalInputArea
              rawText={extRawText}
              fileMeta={extFileMeta}
              detectedFormat={liveExtProbe?.format ?? null}
              disabled={busy}
              errorMsg={errorMsg}
              onTextChange={(val) => {
                setExtRawText(val);
                setErrorMsg('');
              }}
              onFileLoaded={(content, meta) => {
                setExtRawText(content);
                setExtFileMeta(meta);
                setErrorMsg('');
              }}
              onClear={() => {
                setExtRawText('');
                setExtFileMeta(null);
                setErrorMsg('');
              }}
            />
          )}
        </div>
      </>
    );
  }

  // 分析 / 审查态：统一 30px 工具栏 + 纯净列表 + 32px 标准底栏按钮
  return (
    <>
      <div className="flex-none flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 border-b border-line bg-background text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setPhase('idle');
              setErrorMsg('');
            }}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            重选来源
          </Button>

          <span aria-hidden="true" className="w-px h-3.5 bg-line2" />

          {source === 'existing' ? (
            <div className="flex items-center gap-0.5">
              {(
                [
                  { id: 'bookmarks', label: '书签优化', sel: existingCounts.renameSelected, total: existingCounts.renameChanged },
                  { id: 'folders', label: '目录调整', sel: existingCounts.auditSelected, total: existingCounts.auditTotal },
                  { id: 'duplicates', label: '重复书签', sel: existingCounts.dupSelected, total: existingCounts.dupTotal },
                ] as const
              ).map((item) => {
                const active = activeCat === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveCat(item.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 h-[30px] px-2.5 border text-xs cursor-pointer transition-colors',
                      active
                        ? 'border-line2 bg-surface text-ink font-semibold'
                        : 'border-transparent text-ink2 hover:bg-hover hover:text-ink',
                    )}
                  >
                    <span>{item.label}</span>
                    <span
                      className={cn(
                        'font-mono tabular-nums text-[11px]',
                        item.total > 0 ? 'text-accent' : 'text-ink3',
                      )}
                    >
                      {item.total > 0 ? `${item.sel}/${item.total}` : '0'}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-medium text-ink truncate">
                {extFileMeta?.name || '外部粘贴内容'}
              </span>
              {showExternalSubBar && (
                <span className="text-ink3 tabular-nums shrink-0">
                  新增 {extCounts.newCount} 条
                  {extCounts.dupCount > 0 ? ` · 已存在 ${extCounts.dupCount} 条` : ''}
                </span>
              )}
            </div>
          )}

          {errorMsg && <Badge variant="danger">{errorMsg}</Badge>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {phase === 'running' ? (
            <>
              {stageText && (
                <span className="inline-flex items-center gap-1.5 text-ink2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                  <span>{stageText}</span>
                </span>
              )}
              <Button variant="danger-outline" size="sm" onClick={() => abortRef.current?.abort()}>
                停止分析
              </Button>
            </>
          ) : (
            <>
              {showExistingCategoryBar && activeCat === 'bookmarks' && renameRows.length > 0 && (
                <label className="inline-flex items-center gap-1.5 mr-1 text-ink2 cursor-pointer select-none">
                  <Checkbox checked={onlyChanged} onCheckedChange={setOnlyChanged} />
                  <span>仅看改动</span>
                </label>
              )}

              {showExistingCategoryBar && currentCatHasItems && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={handleToggleCurrentCatAll}
                >
                  {isCurrentCatAllSelected ? '取消全选' : '全选本类'}
                </Button>
              )}

              {showExternalSubBar && extCounts.dupCount > 0 && (
                <label className="inline-flex items-center gap-1.5 mr-1 text-ink2 cursor-pointer select-none">
                  <Checkbox checked={extHideDups} onCheckedChange={setExtHideDups} />
                  <span>隐藏已存在</span>
                </label>
              )}

              {showExternalSubBar && extCounts.visibleCount > 0 && extWriteMode === 'merge' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    const next = !extCounts.allVisibleSelected;
                    setExtRows((prev) =>
                      prev.map((r) => (extHideDups && r.isDuplicate ? r : { ...r, selected: next })),
                    );
                  }}
                >
                  {extCounts.allVisibleSelected ? '取消全选' : '全选'}
                </Button>
              )}

              <Button
                variant="outline"
                size="sm"
                disabled={!canStart || busy}
                onClick={handleStart}
              >
                重新分析
              </Button>
            </>
          )}
        </div>
      </div>

      {/* 纯净大列表区 */}
      <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin]">{renderMainBody()}</div>

      {/* 底部执行栏（标准 default 32px 按钮） */}
      <div className="flex-none flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 border-t border-line bg-background">
        <div className="text-xs text-ink2">
          {source === 'external' ? (
            allowFullReplace ? (
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="radio"
                    name="ext-write-mode"
                    checked={extWriteMode === 'merge'}
                    disabled={busy}
                    onChange={() => setExtWriteMode('merge')}
                    className="accent-accent"
                  />
                  <span>智能并入现有目录（{extCounts.selected} 条）</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="radio"
                    name="ext-write-mode"
                    checked={extWriteMode === 'replace'}
                    disabled={busy}
                    onChange={() => setExtWriteMode('replace')}
                    className="accent-accent"
                  />
                  <span>整份替换当前目录（自动存快照）</span>
                </label>
              </div>
            ) : (
              <span>已选 {extCounts.selected} 条 · 执行前自动存历史快照</span>
            )
          ) : (
            <span>已选 {existingCounts.totalSelected} 项 · 执行前自动存历史快照</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" disabled={busy} onClick={onCancel}>
            取消
          </Button>
          <Button disabled={!canApply || busy} onClick={handleApply}>
            {phase === 'applying' ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                应用中…
              </>
            ) : source === 'external' && extWriteMode === 'replace' ? (
              '替换当前目录'
            ) : (
              `应用修改（${source === 'external' ? extCounts.selected : existingCounts.totalSelected}）`
            )}
          </Button>
        </div>
      </div>
    </>
  );
}
