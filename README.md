# NeatTab — 书签导航

![Version](https://img.shields.io/github/package-json/v/wxiach/neattab?style=flat-square&label=version&color=111827)
![Manifest V3](https://img.shields.io/badge/Manifest-V3-2563eb?style=flat-square)
![Browser](https://img.shields.io/badge/Browser-Edge%20%7C%20Chrome-0078d4?style=flat-square)
![Offline First](https://img.shields.io/badge/Privacy-Offline%20First-10b981?style=flat-square)

将浏览器收藏夹直接变成简洁的新标签页。

## 功能介绍

### 新标签页

不用再从狭窄的收藏夹栏里一层层翻找——打开新标签页就能直接浏览多级书签目录，拖拽排序、右键编辑都更顺手，所有数据依然留在浏览器原生收藏夹中。

### 书签搜索

打开新标签页直接输入即可全量检索书签，支持离线即时匹配与按需语义检索：

| 方式 | 说明 |
|---|---|
| 本地即时搜索 | 默认完全离线，支持关键词、中文拼音与首字母、英文缩写、拼写容错及分组路径匹配 |
| AI 语义搜索 | 记不清标题、只记得用途时，按语义联想找回相关书签（需启用 AI） |

### 智能整理

支持整理现有书签或直接导入外部内容，统一审查确认后再写入：

| 功能 | 说明 |
|---|---|
| 书签命名与归类 | 一体化优化冗长标题并归入合适目录，保护「我的收藏」不被移出（需启用 AI） |
| 目录结构优化 | 找出过碎、空目录与待规范目录，列出受影响书签后按需合并、改名或拆分（需启用 AI） |
| 重复书签清理 | 离线扫出重复网址，保留 1 份并按需清理或移回「我的收藏」 |
| 外部内容导入 | 粘贴任意含链接文本或拖入 JSON / HTML / Markdown 文件，自动去重并归入现有目录 |

### 快捷收藏

浏览器自带收藏常要手动改标题、翻目录。点击工具栏图标即可收藏当前页；未开启 AI 时原样保留网页标题，启用 AI 后会结合页面内容给出合适的名称与分类（无合适目录时建议新建），确认一下就能收好。

### 稍后阅读

看到想留着慢慢看的文章或帖子，不必和常用网站混在一起——收藏时会自动识别并归入「阅读清单」，按来源站点归类、按收藏时间倒序排列，回头翻看更清晰。

### 历史快照与导出

每次智能整理或覆盖导入前自动在本地保存一份历史快照（保留最近 10 份），随时可一键恢复；也支持随时手动存档、复制 Markdown，或导出为 JSON / Markdown / 浏览器 HTML 文件。

## 安装与更新

1. 前往 [Releases](https://github.com/wxiach/neattab/releases) 下载最新 `neattab-v*.zip` 并解压。
2. 打开 `edge://extensions`（Chrome 为 `chrome://extensions`），开启 **开发人员模式**。
3. 点击 **加载解压缩的扩展**，选择解压后的目录。

更新时下载新版覆盖原目录，在扩展管理页点击 **重新加载** 即可。
