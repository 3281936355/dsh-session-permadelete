# dsh-session-permadelete

为 DeepSeek Harness 增加真正的「永久删除会话」。DSH 自带的归档只把会话从列表里隐藏，日志仍然留在磁盘上；这个插件会在确认后删除会话本身。

已上架 [DSH 插件市场](https://awesome-dsh-plugin.com/zh/p/3281936355/dsh-session-permadelete/)；需要 **DSH 0.4.0-rc.2 或更高的 0.4.x**。

![永久删除会话确认框](assets/screenshot-dialog.png)

## 使用

1. 在任意会话行末尾打开「⋯」菜单（触屏可长按 / 右键）。
2. 选择「永久删除会话…」。
3. 确认框会列出这次将删除的内容；点「永久删除」执行。

![会话行 ⋯ 菜单中的永久删除入口](assets/screenshot-menu.png)

插件只对普通会话行显示入口。删除当前打开的会话时，侧栏与主视图会自动移除当前会话，无需刷新页面。

## 会删除什么

- 选中的会话；
- 它的隐藏子代理与侧聊会话（`origin` 为 `subagent` / `side` 的递归后代）；可见的分叉会话不会一起删除；
- 通过 DSH 0.4 的官方 `workspaceRegistry.deleteSession()` 删除会话历史与元数据（随 DSH 提供的 JSONL 后端支持，包括旧格式版本文件）；
- 该会话的投影缓存（`storages/session_projcache/sessions/<id>.json*`）；
- 工作区中的成员关系、归档状态与置顶状态（由官方删除接口清理）；
- 以这些会话为目标的定时任务（运行中的任务会停止，暂停/已结束的也会移除）；
- 未出现在其他会话记录中的内容寻址附件（图片对象，以及文件对象和文件名别名）。

## 不会删除什么

- 工作区里的目录和文件，以及 Git worktree 目录；
- 其他会话仍在引用的附件；
- DSH 的图片请求缓存（`cache/attachments/request-images`）；
- 其他插件自行保存的会话级数据。

## 兼容性与限制

- 需要 DSH `0.4.0-rc.2` 或更高的 `0.4.x`（`engines.dsh = ^0.4.0-rc.2`）；0.3 及更早版本不会加载这个版本。
- 仅支持 `sessionPersistence.capabilities().delete === true` 的会话存储后端。随 DSH 提供的 JSONL 后端支持删除；SQLite 后端目前不支持，会被拒绝且不会改文件。
- 会话日志删除、写入锁、子会话级联、工作区/归档/置顶引用清理由 `workspaceRegistry.deleteSession()` 负责。仍在内存中存活的普通 Agent（包括空闲但打开的会话）仍需要先通过 AgentLoop 的 `agentLoop.lifecycle(<session-id>)` 生命周期 effect 释放写入句柄；这个内部名称基于 DSH 0.4.0-rc.2。如果未来的 0.4.x 改变该名称，插件会在**删除日志之前**停止并提示重启 DSH，不会留下半删除会话。
- 会话删除是不可恢复的，没有回收站。
- 另一个已打开会话中尚未发送的附件草稿不会出现在任何会话记录里；如果它与被删会话共用同一内容哈希，清理后请在草稿中重新上传该文件。插件只能依据其他会话的已记录事件与内存事件判断附件是否仍被引用。
- 不建议把本插件用于共享给不可信成员的部署；删除入口只应提供给所有者。

## 安装

- 在 DSH 的插件市场搜索 **dsh-session-permadelete** 或「完整删除会话」，或打开[市场页](https://awesome-dsh-plugin.com/zh/p/3281936355/dsh-session-permadelete/)。
- 也可以直接从 GitHub 安装：`dsh plugin --profile web add github:3281936355/dsh-session-permadelete`（按你的 profile 替换 `web`），或在 DSH 的 **插件 → 添加插件** 中填入 `github:3281936355/dsh-session-permadelete`。
- 本地开发时可在 **插件 → 添加插件** 中选择本目录。启用后若菜单项没有立即出现，请重新打开 DSH。

## 实现说明

- Host 入口 `index.js` 不依赖已安装的 `@deepseek-ai/*` npm 包，因而可以作为无构建的本地 bundle / GitHub 源插件运行。
- 由于 DSH 的 Remote 通常由 Typert 编译器生成，本地 JavaScript 插件在 `client.js` 里手写了与 Host `@Remote` 标记等价的 strict descriptor；Host 端在 0.4.0-rc.2 中走 Gateway 的 SRC 发现路径，Client 使用 `remote:sessionPermadelete` 关联服务键。
- 清理顺序：读取并规划 → 归档根会话（让界面清空当前视图）→ 释放内存中存活的 Agent → 采集附件引用并与其他会话比对 → `workspaceRegistry.deleteSession()`（停止任务、加写锁、删除会话日志、清理工作区/归档/置顶引用）→ 清理剩余定时任务，并在删除附件前再次比对仍打开的会话 → 清理投影缓存与独占附件 → 通知客户端移除。
- 访问范围：读取会话日志、投影缓存和附件引用；删除相关会话数据与独占附件；读取 `DSH_HOME` 定位本地文件。不发起网络请求，不写入工作区里的业务文件。

## English

Permanently delete a local JSONL DSH session from its **⋯** menu with **Delete session permanently…**. After the confirmation dialog, the plugin removes the selected session and its hidden subagent/side conversations, its session history and metadata, projection cache, workspace links, archive/pin markers, schedules targeting it, and image/file attachments that do not appear in any other session record.

This plugin requires **DSH 0.4.0-rc.2 or later within 0.4.x** (`engines.dsh: ^0.4.0-rc.2`). It is listed on the [DSH plugin marketplace](https://awesome-dsh-plugin.com/p/3281936355/dsh-session-permadelete/); install it from the marketplace or with `dsh plugin --profile <profile> add github:3281936355/dsh-session-permadelete`.

Session history deletion, write locks, subagent/side-conversation cascading, and workspace/archive/pin cleanup are handled by DSH's official `workspaceRegistry.deleteSession()` API. A delete-capable persistence backend is required (the shipped JSONL backend supports it; SQLite currently does not). Releasing an ordinary live Agent before the official deletion — including an idle but still-open session — still relies on AgentLoop's internal `agentLoop.lifecycle(<session-id>)` effect name in DSH 0.4.0-rc.2; if a later 0.4.x changes that name, the plugin stops before deleting any logs and asks for a restart instead of leaving a half-deleted session.

The plugin leaves workspace files, independent forks, attachments still referenced by other session records, DSH's request-image cache, and other plugins' private data untouched. Deletion is irreversible. Attachments held only in another open session's unsent draft are not visible to the Host and may need to be re-uploaded if the content hash is shared. It reads session logs, projection cache and attachment references, deletes the related session data and exclusive attachments, and reads `DSH_HOME` to locate local files; it makes no network requests and writes no workspace business files.

## License

[MIT](LICENSE)
