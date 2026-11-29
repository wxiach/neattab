import type { AuditFolderSummary, BatchRenameInput, FolderAuditSuggestion } from './ai.ts';
import { hostOf, isInsideFolder } from './bookmarks.ts';
import { syncEditedBookmarkCopies } from './favSync.ts';
import type { ParsedImportData, ParsedImportFolder } from './transfer.ts';
import type { BookmarkItem, FolderNode } from './types.ts';

export interface ScopeOption {
  id: string;
  label: string;
  items: BatchRenameInput[];
}

export interface FlatFolderOption {
  id: string;
  pathLabel: string;
}

export interface BookmarkRenameChange {
  id: string;
  url: string;
  originalTitle: string;
  nextTitle: string;
  originalFolderId: string;
  nextFolderId: string;
}

/** 扁平化收集所有子分组路径，供重归类下拉选择。 */
export function collectFlatFolders(tops: FolderNode[]): FlatFolderOption[] {
  const out: FlatFolderOption[] = [];

  const walk = (folder: FolderNode, prefix: string) => {
    const pathLabel = prefix ? `${prefix} / ${folder.title}` : folder.title;
    out.push({ id: folder.id, pathLabel });
    for (const child of folder.children) {
      walk(child, pathLabel);
    }
  };

  for (const top of tops) {
    walk(top, '');
  }
  return out;
}

/** 收集用于全局目录体检的目录摘要信息。 */
export function collectAuditFolders(tops: FolderNode[]): AuditFolderSummary[] {
  const out: AuditFolderSummary[] = [];

  const walk = (folder: FolderNode, prefix: string) => {
    const path = prefix ? `${prefix} / ${folder.title}` : folder.title;
    out.push({
      id: folder.id,
      parentId: folder.parentId,
      depth: folder.depth,
      title: folder.title,
      path,
      directCount: folder.items.length,
      totalCount: folder.totalCount,
      samples: folder.items.slice(0, 12).map((it) => ({
        id: it.id,
        title: it.title,
        host: it.host,
      })),
    });

    for (const child of folder.children) {
      walk(child, path);
    }
  };

  for (const top of tops) {
    walk(top, '');
  }
  return out;
}

/**
 * 构建批量整理的可选范围列表：
 * - 根目录中的所有书签均属于「我的收藏」，不纳入智能整理（防止 AI 将收藏项移出根目录导致丢失收藏）。
 * - 分组内的书签被重命名时，会通过 syncEditedBookmarkCopies 自动同步更新根目录对应收藏副本的标题。
 */
export function collectScopeItems(
  tops: FolderNode[],
  _loose: BookmarkItem[],
  _rootId: string,
  currentFolderId: string,
): ScopeOption[] {
  const options: ScopeOption[] = [];

  const walk = (folder: FolderNode, prefix: string, out: BatchRenameInput[]) => {
    const path = prefix ? `${prefix} / ${folder.title}` : folder.title;
    for (const it of folder.items) {
      out.push({ id: it.id, title: it.title, url: it.url, folderId: folder.id, folderPath: path });
    }
    for (const child of folder.children) {
      walk(child, path, out);
    }
  };

  const groupedItems: BatchRenameInput[] = [];
  for (const top of tops) {
    walk(top, '', groupedItems);
  }

  for (const top of tops) {
    const topItems: BatchRenameInput[] = [];
    walk(top, '', topItems);
    if (topItems.length > 0) {
      options.push({ id: top.id, label: `${top.title}（${topItems.length} 条）`, items: topItems });
    }

    for (const sub of top.children) {
      const subItems: BatchRenameInput[] = [];
      walk(sub, top.title, subItems);
      if (subItems.length > 0) {
        options.push({
          id: sub.id,
          label: `　${top.title} / ${sub.title}（${subItems.length} 条）`,
          items: subItems,
        });
      }
    }
  }

  options.push({ id: '__all__', label: `全部书签（${groupedItems.length} 条）`, items: groupedItems });

  const curIdx = options.findIndex((o) => o.id === currentFolderId);
  if (curIdx > 0) {
    const [cur] = options.splice(curIdx, 1);
    options.unshift({ ...cur, label: `当前分组 · ${cur.label}` });
  }
  return options;
}

/** 实时递归核验目录子树内已不含任何书签链接。 */
export async function isFolderTrulyEmpty(folderId: string): Promise<boolean> {
  try {
    const [node] = await chrome.bookmarks.getSubTree(folderId);
    if (!node) return false;

    const hasAnyLink = (n: chrome.bookmarks.BookmarkTreeNode): boolean => {
      if (n.url) return true;
      return (n.children || []).some(hasAnyLink);
    };
    return !hasAnyLink(node);
  } catch {
    return false;
  }
}

/** 批量应用书签重命名与归类，并同步更新根目录收藏副本的标题。 */
export async function applyBookmarkRenames(
  rootId: string,
  changes: BookmarkRenameChange[],
  includeCategory: boolean,
  skipIds?: Set<string>,
): Promise<number> {
  let ok = 0;

  for (const row of changes) {
    if (skipIds?.has(row.id)) continue;
    const nextTitle = row.nextTitle.trim();
    if (!nextTitle) continue;

    if (nextTitle !== row.originalTitle) {
      await chrome.bookmarks.update(row.id, { title: nextTitle });
      await syncEditedBookmarkCopies(rootId, row.id, row.url, { title: nextTitle });
    }

    if (
      includeCategory &&
      row.originalFolderId !== rootId &&
      row.nextFolderId &&
      row.nextFolderId !== row.originalFolderId
    ) {
      await chrome.bookmarks.move(row.id, { parentId: row.nextFolderId });
    }

    ok += 1;
  }

  return ok;
}

/**
 * 批量执行全局目录体检建议：
 * - 按 新建/拆分 → 改名 → 安全合并 → 清理空目录 顺序执行，移除目录前二次校验为空。
 * - 调用方在统一整理入口中会提前保存本地历史快照。
 */
export async function applyFolderAudit(
  rootId: string,
  suggestions: FolderAuditSuggestion[],
  _favorites: string[],
  _skipBackup = false,
): Promise<number> {
  if (suggestions.length === 0) return 0;

  let ok = 0;

  // 1. 新建或拆分目录，并迁入指定书签
  for (const act of suggestions) {
    if (act.type !== 'create' || !act.newName) continue;

    const created = await chrome.bookmarks.create({
      parentId: act.parentId || rootId,
      title: act.newName,
    });
    for (const bid of act.moveBookmarkIds || []) {
      try {
        await chrome.bookmarks.move(bid, { parentId: created.id });
      } catch {
        /* 忽略已被移动或删除的节点 */
      }
    }
    ok += 1;
  }

  // 2. 目录改名
  for (const act of suggestions) {
    if (act.type !== 'rename' || !act.folderId || !act.newName) continue;
    try {
      await chrome.bookmarks.update(act.folderId, { title: act.newName });
      ok += 1;
    } catch {
      /* 忽略失效节点 */
    }
  }

  // 3. 安全合并：先迁出源目录全部子节点，二次复核为空后再移除旧目录
  for (const act of suggestions) {
    if (act.type !== 'merge' || !act.sourceId || !act.targetId || act.sourceId === act.targetId) {
      continue;
    }
    if (await isInsideFolder(act.targetId, act.sourceId)) continue;

    try {
      const [srcNode] = await chrome.bookmarks.getSubTree(act.sourceId);
      for (const child of srcNode?.children || []) {
        await chrome.bookmarks.move(child.id, { parentId: act.targetId });
      }
      if (await isFolderTrulyEmpty(act.sourceId)) {
        await chrome.bookmarks.removeTree(act.sourceId);
      }
      ok += 1;
    } catch {
      /* 忽略失效节点 */
    }
  }

  // 4. 清理空目录：逐一二次复核为空才删除
  for (const act of suggestions) {
    if (act.type !== 'delete_empty' || !act.folderId) continue;
    if (await isFolderTrulyEmpty(act.folderId)) {
      try {
        await chrome.bookmarks.removeTree(act.folderId);
        ok += 1;
      } catch {
        /* 忽略失效节点 */
      }
    }
  }

  return ok;
}

export const NEW_FOLDER_PREFIX = '__new__:';

export interface ExternalBookmarkCandidate {
  uid: string;
  originalTitle: string;
  url: string;
  host: string;
  sourceFolderPath: string;
  draftTitle: string;
  /** 目标目录：现有 folderId、`__new__:路径` 或 rootId（未分组） */
  draftFolderTarget: string;
  isDuplicate: boolean;
  duplicateInPath: string;
  selected: boolean;
}

/** 收集当前收藏夹中所有已有 URL -> 所在路径映射，供外部导入自动去重识别。 */
export function buildExistingUrlPathMap(
  tops: FolderNode[],
  loose: BookmarkItem[],
): Map<string, string> {
  const map = new Map<string, string>();

  const walk = (folder: FolderNode, prefix: string) => {
    const path = prefix ? `${prefix} / ${folder.title}` : folder.title;
    for (const it of folder.items) {
      if (!map.has(it.url)) map.set(it.url, path);
    }
    for (const child of folder.children) walk(child, path);
  };
  for (const top of tops) walk(top, '');

  for (const it of loose) {
    if (!map.has(it.url)) map.set(it.url, '我的收藏');
  }
  return map;
}

/** 将外部解析得到的 ParsedImportData 展平并与现有目录、已有 URL 自动对齐。 */
export function buildExternalCandidates(
  parsed: ParsedImportData,
  rootId: string,
  flatFolders: FlatFolderOption[],
  existingUrls: Map<string, string>,
): ExternalBookmarkCandidate[] {
  const byFullPath = new Map<string, string>();
  const byLeafName = new Map<string, string>();

  for (const f of flatFolders) {
    byFullPath.set(f.pathLabel.toLowerCase(), f.id);
    const leaf = f.pathLabel.split(' / ').pop()?.trim().toLowerCase();
    if (leaf && !byLeafName.has(leaf)) byLeafName.set(leaf, f.id);
  }

  const resolveTarget = (folderPath: string): string => {
    const cleaned = folderPath
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter((s) => s && s !== '未分组' && s !== '根目录')
      .join(' / ');
    if (!cleaned) return rootId;

    const exact = byFullPath.get(cleaned.toLowerCase());
    if (exact) return exact;

    const leaf = cleaned.split(' / ').pop()?.toLowerCase() || '';
    const leafHit = leaf ? byLeafName.get(leaf) : undefined;
    if (leafHit && !cleaned.includes(' / ')) return leafHit;

    return `${NEW_FOLDER_PREFIX}${cleaned}`;
  };

  const out: ExternalBookmarkCandidate[] = [];
  const seenUrl = new Set<string>();
  let seq = 0;

  const pushItem = (title: string, url: string, sourceFolderPath: string) => {
    if (seenUrl.has(url)) return;
    seenUrl.add(url);

    const dupPath = existingUrls.get(url) || '';
    const isDuplicate = Boolean(dupPath);
    out.push({
      uid: `ext-${++seq}`,
      originalTitle: title,
      url,
      host: hostOf(url),
      sourceFolderPath,
      draftTitle: title,
      draftFolderTarget: resolveTarget(sourceFolderPath),
      isDuplicate,
      duplicateInPath: dupPath,
      // 与现有收藏夹重复的链接默认不勾选，避免重复导入
      selected: !isDuplicate,
    });
  };

  for (const it of parsed.loose) {
    pushItem(it.title, it.url, '');
  }

  const walk = (list: ParsedImportFolder[], prefix: string) => {
    for (const f of list) {
      const path = prefix ? `${prefix} / ${f.title}` : f.title;
      for (const it of f.items) pushItem(it.title, it.url, path);
      if (f.children.length > 0) walk(f.children, path);
    }
  };
  walk(parsed.folders, '');

  return out;
}

/**
 * 将用户确认后的外部书签写入对应目录：
 * - 现有目录 ID 直接写入；
 * - `__new__:A / B` 按层级按需创建（若同名目录已存在则自动复用）。
 */
export async function applyExternalImports(
  rootId: string,
  items: Array<{ title: string; url: string; folderTarget: string }>,
  existingFolders: FlatFolderOption[],
): Promise<number> {
  if (items.length === 0) return 0;

  const pathToId = new Map<string, string>();
  for (const f of existingFolders) {
    pathToId.set(f.pathLabel.toLowerCase(), f.id);
  }

  const ensureFolderPath = async (rawPath: string): Promise<string> => {
    const segments = rawPath
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) return rootId;

    let parentId = rootId;
    let accPath = '';

    for (const seg of segments) {
      accPath = accPath ? `${accPath} / ${seg}` : seg;
      const key = accPath.toLowerCase();
      const hit = pathToId.get(key);
      if (hit) {
        parentId = hit;
      } else {
        const created = await chrome.bookmarks.create({ parentId, title: seg });
        pathToId.set(key, created.id);
        parentId = created.id;
      }
    }
    return parentId;
  };

  let ok = 0;
  for (const item of items) {
    const title = item.title.trim() || hostOf(item.url) || item.url;
    let parentId = rootId;
    if (item.folderTarget.startsWith(NEW_FOLDER_PREFIX)) {
      const newPath = item.folderTarget.slice(NEW_FOLDER_PREFIX.length);
      parentId = await ensureFolderPath(newPath);
    } else if (item.folderTarget) {
      parentId = item.folderTarget;
    }

    await chrome.bookmarks.create({ parentId, title, url: item.url });
    ok += 1;
  }

  return ok;
}
