import { findNode, hostOf, isHttpUrl, isLink } from './bookmarks.ts';
import { hasExt } from './storage.ts';
import type { ExportBookmark, ExportData, ExportFolder } from './types.ts';

function dateStamp(withTime = false): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  if (!withTime) return day;
  return `${day}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function exportFolder(node: chrome.bookmarks.BookmarkTreeNode, depth: number): ExportFolder {
  const items: ExportBookmark[] = [];
  const children: ExportFolder[] = [];
  for (const c of node.children || []) {
    if (isLink(c)) items.push({ title: (c.title || '').trim() || hostOf(c.url), url: c.url });
    else if (!c.url) children.push(exportFolder(c, depth + 1));
  }
  const out: ExportFolder = { title: (node.title || '未命名').trim(), items };
  if (depth === 1 || children.length > 0) out.children = children;
  return out;
}

export function buildExportData(
  rootNode: chrome.bookmarks.BookmarkTreeNode,
  favoriteIds: string[] = [],
): ExportData {
  const favIdSet = new Set(Array.isArray(favoriteIds) ? favoriteIds : []);
  const favorites: string[] = [];
  const seenFav = new Set<string>();

  const loose: ExportBookmark[] = [];
  const folders: ExportFolder[] = [];
  for (const child of rootNode.children || []) {
    if (isLink(child)) {
      loose.push({ title: (child.title || '').trim() || hostOf(child.url), url: child.url });
      if (isHttpUrl(child.url) && !seenFav.has(child.url)) {
        seenFav.add(child.url);
        favorites.push(child.url);
      }
      continue;
    }
    if (child.url) continue;
    folders.push(exportFolder(child, 1));
  }

  // 兼容旧版：若调用方仍传入额外 favoriteIds，补充记录其 URL
  if (favIdSet.size > 0) {
    const record = (node: chrome.bookmarks.BookmarkTreeNode) => {
      if (isLink(node) && favIdSet.has(node.id) && !seenFav.has(node.url)) {
        seenFav.add(node.url);
        favorites.push(node.url);
      }
      for (const c of node.children || []) record(c);
    };
    record(rootNode);
  }

  return {
    version: 1,
    root: (rootNode.title || '收藏夹栏').trim(),
    exportedAt: new Date().toISOString(),
    favorites,
    loose,
    folders,
  };
}

export function downloadText(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadJson(data: unknown, filename: string): void {
  downloadText(`${JSON.stringify(data, null, 2)}\n`, filename, 'application/json;charset=utf-8');
}

function escapeMdTitle(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/([\[\]])/g, '\\$1').trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** 将导出数据序列化为人类可读、且可无损导回的 Markdown 文档。 */
export function exportAsMarkdown(data: ExportData): string {
  const lines: string[] = [];

  if (data.loose.length > 0) {
    lines.push('## 我的收藏', '');
    for (const item of data.loose) {
      lines.push(`- [${escapeMdTitle(item.title || hostOf(item.url))}](${item.url})`);
    }
    lines.push('');
  }

  const walk = (folders: ExportFolder[], level: number) => {
    const prefix = '#'.repeat(Math.min(level, 6));
    for (const folder of folders) {
      lines.push(`${prefix} ${folder.title.trim() || '未命名'}`, '');
      for (const item of folder.items) {
        lines.push(`- [${escapeMdTitle(item.title || hostOf(item.url))}](${item.url})`);
      }
      if (folder.items.length > 0) lines.push('');
      if (folder.children?.length) walk(folder.children, level + 1);
    }
  };
  walk(data.folders, 2);

  return `${lines.join('\n').trim()}\n`;
}

/** 将导出数据序列化为标准 Netscape Bookmark HTML（Edge / Chrome / Firefox 通用）。 */
export function exportAsHtml(data: ExportData): string {
  const lines: string[] = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
  ];

  for (const item of data.loose) {
    lines.push(`    <DT><A HREF="${escapeHtml(item.url)}">${escapeHtml(item.title)}</A>`);
  }

  const walk = (folders: ExportFolder[], indent: number) => {
    const pad = '    '.repeat(indent);
    for (const folder of folders) {
      lines.push(`${pad}<DT><H3>${escapeHtml(folder.title)}</H3>`);
      lines.push(`${pad}<DL><p>`);
      for (const item of folder.items) {
        lines.push(`${pad}    <DT><A HREF="${escapeHtml(item.url)}">${escapeHtml(item.title)}</A>`);
      }
      if (folder.children?.length) walk(folder.children, indent + 1);
      lines.push(`${pad}</DL><p>`);
    }
  };
  walk(data.folders, 1);

  lines.push('</DL><p>', '');
  return lines.join('\n');
}

export async function readRootExportData(rootId: string, favoriteIds: string[]): Promise<ExportData> {
  if (!hasExt) throw new Error('当前非扩展环境，无法读取书签');
  const [treeRoot] = await chrome.bookmarks.getTree();
  const rootNode = findNode(treeRoot, rootId) || (treeRoot.children || [])[0];
  if (!rootNode) throw new Error('未找到数据源目录');
  return buildExportData(rootNode, favoriteIds);
}

export async function exportRoot(rootId: string, favoriteIds: string[]): Promise<ExportData> {
  const data = await readRootExportData(rootId, favoriteIds);
  downloadJson(data, `neattab-bookmarks-${dateStamp(false)}.json`);
  return data;
}

export function downloadExportData(data: ExportData, format: 'json' | 'md' | 'html'): void {
  const stamp = dateStamp(false);
  if (format === 'md') {
    downloadText(exportAsMarkdown(data), `neattab-bookmarks-${stamp}.md`, 'text/markdown;charset=utf-8');
    return;
  }
  if (format === 'html') {
    downloadText(exportAsHtml(data), `neattab-bookmarks-${stamp}.html`, 'text/html;charset=utf-8');
    return;
  }
  downloadJson(data, `neattab-bookmarks-${stamp}.json`);
}

export function exportDataToParsedImport(data: ExportData): ParsedImportData {
  const mapFolder = (f: ExportFolder): ParsedImportFolder => ({
    title: f.title,
    items: f.items.map((it) => ({ title: it.title, url: it.url })),
    children: (f.children || []).map(mapFolder),
  });
  return {
    loose: data.loose.map((it) => ({ title: it.title, url: it.url })),
    folders: data.folders.map(mapFolder),
    favorites: [...data.favorites],
    hasFavorites: true,
  };
}

export function extractJsonText(raw: string): string {
  const text = String(raw || '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  return text;
}

export interface ParsedImportFolder {
  title: string;
  items: ExportBookmark[];
  children: ParsedImportFolder[];
}

export interface ParsedImportData {
  loose: ExportBookmark[];
  folders: ParsedImportFolder[];
  favorites: string[];
  hasFavorites: boolean;
}

export interface ParseImportStats {
  topCount: number;
  subCount: number;
  itemCount: number;
  favCount: number;
  skipped: number;
}

export type ParseImportResult =
  | { ok: true; data: ParsedImportData; stats: ParseImportStats }
  | { ok: false; error: string };

export function parseImportText(rawText: string): ParseImportResult {
  const cleaned = extractJsonText(rawText);
  if (!cleaned) return { ok: false, error: '请选择文件或粘贴 JSON 内容' };

  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch {
    return { ok: false, error: 'JSON 解析失败，请检查格式是否完整' };
  }

  const obj = (Array.isArray(raw) ? { folders: raw } : raw) as Record<string, unknown> | null;
  if (!obj || typeof obj !== 'object') return { ok: false, error: 'JSON 根节点必须是对象或分组数组' };

  let skipped = 0;
  const normItem = (it: unknown): ExportBookmark | null => {
    const rec = it as Record<string, unknown> | null;
    if (!rec || typeof rec !== 'object' || !isHttpUrl(String(rec.url || ''))) {
      skipped += 1;
      return null;
    }
    const url = String(rec.url).trim();
    const title = String(rec.title || '').trim() || hostOf(url) || url;
    return { title, url };
  };

  const loose: ExportBookmark[] = [];
  for (const it of Array.isArray(obj.loose) ? obj.loose : []) {
    const clean = normItem(it);
    if (clean) loose.push(clean);
  }

  const folders: ParsedImportFolder[] = [];
  let subCount = 0;
  let itemCount = loose.length;

  const parseFolder = (node: unknown, depth: number): ParsedImportFolder | null => {
    const rec = node as Record<string, unknown> | null;
    if (!rec || typeof rec !== 'object') return null;
    const title = String(rec.title || '').trim() || '未命名';
    const items: ExportBookmark[] = [];
    for (const it of Array.isArray(rec.items) ? rec.items : []) {
      const clean = normItem(it);
      if (clean) items.push(clean);
    }
    const children: ParsedImportFolder[] = [];
    for (const ch of Array.isArray(rec.children) ? rec.children : []) {
      const sub = parseFolder(ch, depth + 1);
      if (sub) children.push(sub);
    }
    if (depth >= 2) subCount += 1;
    itemCount += items.length;
    return { title, items, children };
  };

  for (const f of Array.isArray(obj.folders) ? obj.folders : []) {
    const top = parseFolder(f, 1);
    if (top) folders.push(top);
  }

  const hasFavorites = Array.isArray(obj.favorites);
  const favorites: string[] = [];
  const favSeen = new Set<string>();
  for (const u of hasFavorites ? (obj.favorites as unknown[]) : []) {
    if (typeof u === 'string' && isHttpUrl(u)) {
      const trimmed = u.trim();
      if (!favSeen.has(trimmed)) {
        favSeen.add(trimmed);
        favorites.push(trimmed);
      }
    }
  }

  if (itemCount === 0 && folders.length === 0) {
    return { ok: false, error: '未识别到有效的书签或分组（请检查 folders / loose 字段）' };
  }

  return {
    ok: true,
    data: { loose, folders, favorites, hasFavorites },
    stats: { topCount: folders.length, subCount, itemCount, favCount: favorites.length, skipped },
  };
}

export type DetectedImportFormat = 'json' | 'html' | 'markdown' | 'freetext';

function computeParsedStats(data: ParsedImportData, skipped = 0): ParseImportStats {
  let subCount = 0;
  let itemCount = data.loose.length;

  const walk = (list: ParsedImportFolder[], depth: number) => {
    for (const f of list) {
      if (depth >= 2) subCount += 1;
      itemCount += f.items.length;
      walk(f.children, depth + 1);
    }
  };
  walk(data.folders, 1);

  return {
    topCount: data.folders.length,
    subCount,
    itemCount,
    favCount: data.favorites.length,
    skipped,
  };
}

/** 解析 Edge / Chrome / Firefox 导出的标准 Netscape 书签 HTML。 */
export function parseBrowserHtml(html: string): ParseImportResult {
  const tokenRe = /<h3\b[^>]*>([\s\S]*?)<\/h3>|<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>|(<dl\b[^>]*>)|(<\/dl>)/gi;
  const rootFolders: ParsedImportFolder[] = [];
  const loose: ExportBookmark[] = [];
  const stack: ParsedImportFolder[] = [];
  let pendingFolder: ParsedImportFolder | null = null;
  let dlDepth = 0;
  let skipped = 0;

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(html)) !== null) {
    const [, h3Inner, hrefDouble, hrefSingle, aInner, dlOpen, dlClose] = match;

    if (h3Inner !== undefined) {
      const title = unescapeHtml(h3Inner.replace(/<[^>]+>/g, '')).trim() || '未命名';
      pendingFolder = { title, items: [], children: [] };
      continue;
    }

    if (dlOpen !== undefined) {
      dlDepth += 1;
      if (pendingFolder) {
        if (stack.length > 0) stack[stack.length - 1].children.push(pendingFolder);
        else rootFolders.push(pendingFolder);
        stack.push(pendingFolder);
        pendingFolder = null;
      }
      continue;
    }

    if (dlClose !== undefined) {
      if (dlDepth > 0) dlDepth -= 1;
      if (stack.length > 0 && stack.length >= dlDepth) {
        stack.pop();
      }
      pendingFolder = null;
      continue;
    }

    const rawUrl = unescapeHtml((hrefDouble ?? hrefSingle ?? '').trim());
    if (!isHttpUrl(rawUrl)) {
      skipped += 1;
      continue;
    }
    const title = unescapeHtml((aInner || '').replace(/<[^>]+>/g, '')).trim() || hostOf(rawUrl) || rawUrl;
    const bookmark: ExportBookmark = { title, url: rawUrl };
    if (stack.length > 0) stack[stack.length - 1].items.push(bookmark);
    else loose.push(bookmark);
  }

  // 若只有一个常见浏览器顶层壳目录（如“收藏夹栏”/“书签栏”），自动展开其内容
  let finalFolders = rootFolders;
  let finalLoose = loose;
  if (
    rootFolders.length === 1 &&
    loose.length === 0 &&
    /^(收藏夹栏|书签栏|Bookmarks bar|Favorites bar)$/i.test(rootFolders[0].title)
  ) {
    finalLoose = rootFolders[0].items;
    finalFolders = rootFolders[0].children;
  }

  const data: ParsedImportData = {
    loose: finalLoose,
    folders: finalFolders,
    favorites: [],
    hasFavorites: false,
  };
  const stats = computeParsedStats(data, skipped);
  if (stats.itemCount === 0 && stats.topCount === 0) {
    return { ok: false, error: '未在 HTML 中识别到有效的书签链接' };
  }
  return { ok: true, data, stats };
}

/** 解析带标题层级或列表链接的 Markdown 书签文本。 */
export function parseMarkdownBookmarks(md: string): ParseImportResult {
  const lines = String(md || '').split(/\r?\n/);
  const folders: ParsedImportFolder[] = [];
  const loose: ExportBookmark[] = [];
  const favorites: string[] = [];
  const stack: Array<{ level: number; folder: ParsedImportFolder | null; isLooseBucket: boolean }> = [];
  let skipped = 0;

  const headingRe = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/;
  const mdLinkRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;

  for (const line of lines) {
    const hMatch = line.match(headingRe);
    if (hMatch) {
      const level = hMatch[1].length;
      const title = hMatch[2].trim();
      while (stack.length > 0 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      if (stack.length === 0 && /^(我的收藏|未分组)$/.test(title)) {
        stack.push({ level, folder: null, isLooseBucket: true });
      } else {
        const folder: ParsedImportFolder = { title: title || '未命名', items: [], children: [] };
        const parent = stack[stack.length - 1]?.folder || null;
        if (parent) parent.children.push(folder);
        else folders.push(folder);
        stack.push({ level, folder, isLooseBucket: false });
      }
      continue;
    }

    mdLinkRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = mdLinkRe.exec(line)) !== null) {
      const rawUrl = m[2].trim().replace(/[.,;!?]+$/, '');
      if (!isHttpUrl(rawUrl)) {
        skipped += 1;
        continue;
      }
      const title = m[1].replace(/\\([\[\]])/g, '$1').trim() || hostOf(rawUrl) || rawUrl;
      const top = stack[stack.length - 1];
      if (top?.folder) {
        top.folder.items.push({ title, url: rawUrl });
      } else {
        loose.push({ title, url: rawUrl });
        if (top?.isLooseBucket && !favorites.includes(rawUrl)) {
          favorites.push(rawUrl);
        }
      }
    }
  }

  const data: ParsedImportData = {
    loose,
    folders,
    favorites,
    hasFavorites: favorites.length > 0,
  };
  const stats = computeParsedStats(data, skipped);
  if (stats.itemCount === 0 && stats.topCount === 0) {
    return { ok: false, error: '未在 Markdown 中识别到有效的书签链接' };
  }
  return { ok: true, data, stats };
}

/** 从任意自由文本（聊天记录、备忘录、纯链接清单等）中离线提取 URL。 */
export function parseLooseUrls(text: string): ParseImportResult {
  const lines = String(text || '').split(/\r?\n/);
  const urlRe = /https?:\/\/[^\s<>"')\]，。；、！？]+/gi;
  const seen = new Set<string>();
  const loose: ExportBookmark[] = [];

  for (const line of lines) {
    urlRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = urlRe.exec(line)) !== null) {
      const url = m[0].replace(/[.,;:!?)]+$/, '');
      if (!isHttpUrl(url) || seen.has(url)) continue;
      seen.add(url);

      // 优先取链接前的简短说明作为临时标题，否则回退为域名
      const before = line
        .slice(0, m.index)
        .replace(/^[\s\-*•\d.)]+/, '')
        .replace(/[:：\-\s]+$/, '')
        .trim();
      const title = before && before.length <= 40 ? before : hostOf(url) || url;
      loose.push({ title, url });
    }
  }

  const data: ParsedImportData = {
    loose,
    folders: [],
    favorites: [],
    hasFavorites: false,
  };
  const stats = computeParsedStats(data, 0);
  if (stats.itemCount === 0) {
    return { ok: false, error: '未在内容中发现 http/https 链接，可粘贴带网址的文本或选择书签文件' };
  }
  return { ok: true, data, stats };
}

/** 自动识别输入格式（JSON / 浏览器 HTML / Markdown / 自由文本）并执行本地解析。 */
export function detectAndParseImport(rawText: string): {
  format: DetectedImportFormat;
  result: ParseImportResult;
} {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { format: 'freetext', result: { ok: false, error: '请拖入书签文件或直接粘贴任意含链接的文本' } };
  }

  const cleaned = extractJsonText(trimmed);
  if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
    const jsonRes = parseImportText(trimmed);
    if (jsonRes.ok) return { format: 'json', result: jsonRes };
    // 如果看起来是完整 JSON 但解析失败，直接返回 JSON 错误；若只是含方括号的 Markdown 链接则继续判断
    if (cleaned.startsWith('{') || /^\[\s*\{/.test(cleaned)) {
      return { format: 'json', result: jsonRes };
    }
  }

  if (/NETSCAPE-Bookmark-file|<dt>\s*<(a|h3)\b|<a\b[^>]*href\s*=/i.test(trimmed)) {
    return { format: 'html', result: parseBrowserHtml(trimmed) };
  }

  if (/\[[^\]]+\]\(https?:\/\/[^\s)]+\)/.test(trimmed)) {
    return { format: 'markdown', result: parseMarkdownBookmarks(trimmed) };
  }

  return { format: 'freetext', result: parseLooseUrls(trimmed) };
}

/** 将 AI 解析输出的带路径书签列表组装为嵌套的 ParsedImportData 树。 */
export function buildParsedImportFromPathItems(
  items: Array<{ title: string; url: string; folderPath: string }>,
): ParseImportResult {
  const loose: ExportBookmark[] = [];
  const folders: ParsedImportFolder[] = [];
  const seen = new Set<string>();

  const ensureFolder = (segments: string[]): ParsedImportFolder => {
    let list = folders;
    let current!: ParsedImportFolder;
    for (const seg of segments) {
      let found = list.find((f) => f.title === seg);
      if (!found) {
        found = { title: seg, items: [], children: [] };
        list.push(found);
      }
      current = found;
      list = found.children;
    }
    return current;
  };

  for (const row of items) {
    const url = String(row.url || '').trim();
    if (!isHttpUrl(url) || seen.has(url)) continue;
    seen.add(url);

    const title = String(row.title || '').trim() || hostOf(url) || url;
    const rawPath = String(row.folderPath || '').trim();
    const segments = rawPath
      .split(/\s*\/\s*/)
      .map((s) => s.trim())
      .filter((s) => s && s !== '未分组' && s !== '根目录');

    if (segments.length === 0) {
      loose.push({ title, url });
    } else {
      ensureFolder(segments).items.push({ title, url });
    }
  }

  const data: ParsedImportData = {
    loose,
    folders,
    favorites: [],
    hasFavorites: false,
  };
  const stats = computeParsedStats(data, 0);
  if (stats.itemCount === 0) {
    return { ok: false, error: 'AI 未从内容中提取到有效书签链接' };
  }
  return { ok: true, data, stats };
}

function indexExistingBookmarks(
  node: chrome.bookmarks.BookmarkTreeNode,
  pool: Map<string, chrome.bookmarks.BookmarkTreeNode[]>,
  nonHttp: chrome.bookmarks.BookmarkTreeNode[],
): void {
  for (const c of node.children || []) {
    if (c.url && isHttpUrl(c.url)) {
      if (!pool.has(c.url)) pool.set(c.url, []);
      pool.get(c.url)!.push(c);
    } else if (c.url) {
      nonHttp.push(c);
    } else {
      indexExistingBookmarks(c, pool, nonHttp);
    }
  }
}

export type ImportResult =
  | { mode: 'append'; wrapTitle: string }
  | { mode: 'replace'; favorites: string[] };

export async function applyImport(
  rootId: string,
  parsedData: ParsedImportData,
  mode: 'replace' | 'append',
  currentFavorites: string[],
  skipDownload = false,
): Promise<ImportResult> {
  const extReady = typeof chrome !== 'undefined' && Boolean(chrome.bookmarks);
  if (!extReady) throw new Error('当前非扩展环境，无法写入书签');
  const [treeRoot] = await chrome.bookmarks.getTree();
  const rootNode = findNode(treeRoot, rootId) || (treeRoot.children || [])[0];
  if (!rootNode) throw new Error('未找到目标目录');

  const createTree = async (
    parentId: string,
    folderList: ParsedImportFolder[],
    placeFn: (pid: string, it: ExportBookmark) => Promise<unknown>,
  ) => {
    for (const f of folderList) {
      const created = await chrome.bookmarks.create({ parentId, title: f.title });
      for (const it of f.items) await placeFn(created.id, it);
      if (f.children.length) await createTree(created.id, f.children, placeFn);
    }
  };

  if (mode === 'append') {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const wrapTitle = `导入整理 ${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const wrap = await chrome.bookmarks.create({ parentId: rootNode.id, title: wrapTitle });
    const createLink = (parentId: string, it: ExportBookmark) =>
      chrome.bookmarks.create({ parentId, title: it.title, url: it.url });
    for (const it of parsedData.loose) await createLink(wrap.id, it);
    await createTree(wrap.id, parsedData.folders, createLink);
    return { mode: 'append', wrapTitle };
  }

  const backup = buildExportData(rootNode, currentFavorites);
  if (!skipDownload && typeof document !== 'undefined') {
    downloadJson(backup, `neattab-backup-${dateStamp(true)}.json`);
  }

  const pool = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>();
  const preservedNonHttp: chrome.bookmarks.BookmarkTreeNode[] = [];
  indexExistingBookmarks(rootNode, pool, preservedNonHttp);

  const urlToId = new Map<string, string>();
  const placeItem = async (parentId: string, item: ExportBookmark) => {
    const queue = pool.get(item.url);
    let id = '';
    if (queue && queue.length) {
      const reused = queue.shift()!;
      await chrome.bookmarks.move(reused.id, { parentId });
      if ((reused.title || '') !== item.title) {
        await chrome.bookmarks.update(reused.id, { title: item.title });
      }
      id = reused.id;
    } else {
      const created = await chrome.bookmarks.create({ parentId, title: item.title, url: item.url });
      id = created.id;
    }
    if (!urlToId.has(item.url)) urlToId.set(item.url, id);
    return id;
  };

  const tmp = await chrome.bookmarks.create({ parentId: rootNode.id, title: '_neattab_import_tmp_' });
  const looseUrlSet = new Set(parsedData.loose.map((it) => it.url));
  const titleByUrl = new Map<string, string>();
  const collectTitles = (list: ParsedImportFolder[]) => {
    for (const f of list) {
      for (const it of f.items) if (!titleByUrl.has(it.url)) titleByUrl.set(it.url, it.title);
      collectTitles(f.children);
    }
  };
  collectTitles(parsedData.folders);

  for (const it of parsedData.loose) await placeItem(tmp.id, it);
  // 兼容旧版 JSON 备份：若 favorites 中有未出现在 loose 里的 URL，自动补建一份根目录收藏副本
  if (parsedData.hasFavorites) {
    for (const favUrl of parsedData.favorites) {
      if (looseUrlSet.has(favUrl)) continue;
      const title = titleByUrl.get(favUrl);
      if (!title) continue;
      looseUrlSet.add(favUrl);
      await chrome.bookmarks.create({ parentId: tmp.id, title, url: favUrl });
    }
  }
  await createTree(tmp.id, parsedData.folders, placeItem);
  for (const special of preservedNonHttp) {
    await chrome.bookmarks.move(special.id, { parentId: tmp.id });
  }

  const [treeAfterStage] = await chrome.bookmarks.getTree();
  const freshRoot = findNode(treeAfterStage, rootNode.id);
  for (const c of freshRoot?.children || []) {
    if (c.id === tmp.id) continue;
    if (c.url) await chrome.bookmarks.remove(c.id);
    else await chrome.bookmarks.removeTree(c.id);
  }

  const [treeBeforePromote] = await chrome.bookmarks.getTree();
  const freshTmp = findNode(treeBeforePromote, tmp.id);
  const restoredFavs: string[] = [];
  for (const c of freshTmp?.children || []) {
    await chrome.bookmarks.move(c.id, { parentId: rootNode.id });
    if (isLink(c) && !restoredFavs.includes(c.id)) restoredFavs.push(c.id);
  }
  await chrome.bookmarks.remove(tmp.id);

  if (chrome.storage?.local) {
    await chrome.storage.local.set({ favorites: [], view: null, expanded: null });
  }
  return { mode: 'replace', favorites: restoredFavs };
}
