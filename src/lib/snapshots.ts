import { findNode } from './bookmarks.ts';
import { hasExt } from './storage.ts';
import { applyImport, buildExportData, exportDataToParsedImport } from './transfer.ts';
import type { ExportData, ExportFolder } from './types.ts';

export const SNAPSHOTS_STORAGE_KEY = 'neattab_snapshots';
export const MAX_SNAPSHOTS = 10;

export interface SnapshotStats {
  folderCount: number;
  itemCount: number;
  favCount: number;
}

export interface BookmarkSnapshot {
  id: string;
  createdAt: number;
  reason: string;
  stats: SnapshotStats;
  data: ExportData;
}

/** 统计导出快照中的分组数、书签数与星标数。 */
export function countExportStats(data: ExportData): SnapshotStats {
  let folderCount = 0;
  let itemCount = data.loose.length;

  const walk = (list: ExportFolder[]) => {
    for (const f of list) {
      folderCount += 1;
      itemCount += f.items.length;
      if (f.children?.length) walk(f.children);
    }
  };
  walk(data.folders);

  return {
    folderCount,
    itemCount,
    favCount: data.favorites.length,
  };
}

/** 将新快照插入列表头部并按上限裁剪。 */
export function appendSnapshotList(
  existing: BookmarkSnapshot[],
  next: BookmarkSnapshot,
  limit = MAX_SNAPSHOTS,
): BookmarkSnapshot[] {
  return [next, ...existing.filter((item) => item.id !== next.id)].slice(0, limit);
}

function storageAvailable(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.storage?.local?.get === 'function' &&
    typeof chrome.storage?.local?.set === 'function'
  );
}

function normalizeStoredSnapshots(raw: unknown): BookmarkSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const valid: BookmarkSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<BookmarkSnapshot>;
    if (!rec.id || !rec.data || typeof rec.createdAt !== 'number') continue;
    valid.push({
      id: String(rec.id),
      createdAt: rec.createdAt,
      reason: String(rec.reason || '手动存档'),
      stats: rec.stats || countExportStats(rec.data),
      data: rec.data,
    });
  }
  return valid.sort((a, b) => b.createdAt - a.createdAt);
}

export async function listSnapshots(): Promise<BookmarkSnapshot[]> {
  if (!storageAvailable()) return [];
  try {
    const res = await chrome.storage.local.get(SNAPSHOTS_STORAGE_KEY);
    return normalizeStoredSnapshots(res[SNAPSHOTS_STORAGE_KEY]);
  } catch {
    return [];
  }
}

async function writeSnapshots(list: BookmarkSnapshot[]): Promise<void> {
  if (!storageAvailable()) return;
  await chrome.storage.local.set({ [SNAPSHOTS_STORAGE_KEY]: list.slice(0, MAX_SNAPSHOTS) });
}

/**
 * 读取当前数据源书签并保存为一条本地快照（不触发浏览器文件下载）。
 * 用于智能整理、替换导入、恢复快照前自动兜底，或用户手动存档。
 */
export async function saveSnapshot(
  rootId: string,
  favoriteIds: string[],
  reason: string,
): Promise<BookmarkSnapshot | null> {
  if (!hasExt && typeof chrome?.bookmarks?.getTree !== 'function') return null;

  const [treeRoot] = await chrome.bookmarks.getTree();
  const rootNode = findNode(treeRoot, rootId) || (treeRoot.children || [])[0];
  if (!rootNode) return null;

  const data = buildExportData(rootNode, favoriteIds);
  const now = Date.now();
  const snapshot: BookmarkSnapshot = {
    id: `snap_${now}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now,
    reason: reason.trim() || '手动存档',
    stats: countExportStats(data),
    data,
  };

  const existing = await listSnapshots();
  const nextList = appendSnapshotList(existing, snapshot);
  await writeSnapshots(nextList);
  return snapshot;
}

export async function deleteSnapshot(id: string): Promise<BookmarkSnapshot[]> {
  const existing = await listSnapshots();
  const nextList = existing.filter((s) => s.id !== id);
  await writeSnapshots(nextList);
  return nextList;
}

/**
 * 恢复指定历史快照：
 * 恢复前自动存一条「恢复快照前」的本地快照，确保误点恢复也能再次撤回。
 */
export async function restoreSnapshot(
  rootId: string,
  snapshot: BookmarkSnapshot,
  currentFavorites: string[],
): Promise<{ favorites: string[] }> {
  await saveSnapshot(rootId, currentFavorites, '恢复快照前');
  const parsed = exportDataToParsedImport(snapshot.data);
  const res = await applyImport(rootId, parsed, 'replace', currentFavorites, true);
  return { favorites: res.mode === 'replace' ? res.favorites : currentFavorites };
}
