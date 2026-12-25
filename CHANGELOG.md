# Changelog / 更新日志

## 3.0.0 · 2026-12-22

### English

- Search the conflict list by path, review unresolved and resolved files separately, and accept one side for a selection or the entire unresolved group. The confirmation lists overwrites, deletions, record removals and skips.
- Resolve binary and large files by choosing a side. When both sides deleted a path, removing the conflict record preserves any file that has since reappeared.
- Protect unapplied three-way merge drafts and recheck files before staging or aborting. If an editor saves to the original file during replacement or deletion, JetGit checks for late changes and reports the backup location or recovery failure.

### 简体中文

- 冲突列表按未解决和已解决分组，支持按路径搜索、多选和整组接受一侧。暂存前可核对覆盖、删除、仅移除记录和跳过的数量。
- 二进制文件和超出三栏编辑上限的大文件可直接接受一侧。双方均已删除该路径时，仅移除冲突记录，保留工作区重新出现的文件。
- 保护未应用的三栏草稿，暂存或中止前复查文件状态。覆盖或删除期间，若外部编辑器仍向原文件写入，JetGit 会检查迟到的保存并提示备份位置或恢复失败原因。

## 2.0.0 · 2026-12-21

### English

- Preview a local branch push, edit the remote destination and inspect per-commit file diffs. Push the reviewed commit and preserve existing upstream settings even with restricted fetch refspecs.
- Allow a separately confirmed force push with an explicit lease, including after a local rollback. The commit menu still supports fast-forward pushes only.
- Review operation results across repositories in the session notification timeline. Use in-panel dialogs with Enter and input method support.
- Reject stale confirmations when a different conflict operation has started, even if HEAD and the branch name are unchanged.

### 简体中文

- 本地分支支持推送预览，可修改目标远端和分支，按提交查看文件差异。推送锁定已预览的提交，限制 Fetch 范围时也保留已有上游。
- 分支推送支持单独确认的强制推送，通过显式租约校验远端版本，覆盖本地回退场景。提交菜单仍只允许快进推送。
- 新增跨仓库的会话通知时间线。面板输入弹窗支持回车提交，并防止输入法组词和长按回车误触。
- 即使 HEAD 和分支名相同，切换冲突操作后也会拒绝旧的继续或中止确认。

## 1.2.3

- **EN** — Allow fast-forward pushes across merges. Handle remote names containing slashes and Windows-style relative paths in comparisons. Disable branch changes during conflicts and clarify detached HEAD and empty branch lists.
- **中文** — 支持快进推送含合并提交的历史，修复含斜杠的远端分组、拉取与签出。比较筛选支持反斜杠相对路径。冲突期间禁用分支写操作，简化分离 HEAD 显示并补充空分支提示。

## 1.2.2

- **EN** — Filtering after a failed comparison keeps the error and retry button visible. Clicking the branch button again closes the picker and its submenu.
- **中文** — 分支比较读取失败后，修改筛选条件会保留错误提示和重新加载按钮，避免误报分支包含关系。再次点击顶部分支按钮可收起弹窗和子菜单。

## 1.2.1

- **EN** — Selecting two branches now highlights them without opening a menu. Right-click either selected branch to compare commits or files.
- **中文** — 双选分支后仅高亮。右键点击任一已选分支可比较提交或查看文件差异。

## 1.2.0

- **EN** — The left branch tree now shows only Local and Remote groups without counts. Compare branches in two stacked panes with independent filters, changed files and commit details. Click outside a context menu or leave the panel to dismiss it.
- **中文** — 左侧分支树仅保留本地、远程分组，去掉分组数量。分支比较改为上下双栏，可分别筛选独有提交、查看变更文件与提交详情。点击空白处或离开面板即可收起右键菜单。

## 1.1.0

- **EN** — Shared searchable branch picker with Fetch and per-remote groups. Compare two branches with Cmd/Ctrl, inspect working tree changes, and access grouped revision, history, and navigation actions.
- **中文** — 状态栏和面板共用分支搜索、Fetch 和按远端分组的菜单。新增 ⌘ / Ctrl 双分支比较、工作树差异，以及分组的提交右键操作和父子提交导航。

## 1.0.0

### English
- First stable **1.0.0** Marketplace release of **JetGit Graph** (`MiloFeng.jetgit-graph`) built on the audited and hardened runtime baseline.
- Full **English & Simplified Chinese** bilingual Marketplace README with top language switcher, step-by-step workflow, command/settings reference, and `keybindings.json` shortcut setup guide.
- Updated bilingual `CHANGELOG.md`, `SUPPORT.md`, and `PRIVACY.md`, bundled with MIT `LICENSE.txt` and CodeMirror 6 `NOTICE.txt`.

### 简体中文
- 基于终审放行与安全加固后的运行时基线发布 **JetGit Graph**（`MiloFeng.jetgit-graph`）首个 **1.0.0** 正式版本。
- 全面升级为 **English / 简体中文双语说明**，包含顶部语言跳转、分步操作指南、全部 5 个命令与设置项速查表及 `keybindings.json` 快捷键自定义示例。
- 同步更新双语更新日志、支持说明与隐私说明，完整随附 MIT `LICENSE.txt` 与第三方声明 `NOTICE.txt`。

## 0.1.3

- **EN**: Expanded Git diagnostic redaction across non-HTTP URLs, credentials, query strings, and auth headers; stripped `GIT_TRACE*` / `GIT_CURL_VERBOSE`; fixed modify/delete conflict deletion handling; blocked isolated-CR (`\r`) conflict files safely; preferred `vscode.git` binary path; tightened NTFS `.git` path checks and Webview CSP (`base-uri 'none'`, `form-action 'none'`); enforced 2 MB per-side Diff cap.
- **中文**：扩展 Git 诊断脱敏范围并剥离 `GIT_TRACE*` / `GIT_CURL_VERBOSE`；修复删除/修改冲突写入空文件问题；安全拦截含孤立 CR（`\r`）的冲突文件；优先使用 `vscode.git` 绝对路径并收紧 NTFS `.git` 校验；补全 Webview CSP 与 2 MB Diff 上限。

## 0.1.2

- **EN**: Preserved original Git checkout line endings (LF/CRLF) when directly accepting a side or applying accept-all-left/right in the 3-way merge editor; respected `.gitattributes` / `core.autocrlf` for manual or mixed edits.
- **中文**：修复 LF/CRLF 跨换行冲突在直接接受单侧或全部接受单侧后改写换行符的问题，手动或混合采纳默认沿用本地检出规则。

## 0.1.1

- **EN**: Added "Skip Empty Commit" recovery after resolving cherry-pick conflicts that produce an empty commit; fixed Fetch status race before initial Webview mount and duplicate hunk append on rapid double-clicks.
- **中文**：新增 Cherry-Pick 空提交「跳过空提交」恢复流程；修复首帧加载前 Fetch 状态异常及快速连点重复追加代码块问题。

## 0.1.0

- **EN**: Initial preview with three-column Git branch graph, native read-only Diff, two-entry targeted branch actions, CodeMirror 6 editable 3-way conflict merger, and configurable AutoFetch.
- **中文**：首次本地试用版本。实现三栏分支图、原生只读 Diff、双入口定向分支操作、可编辑三栏冲突合并器与可配置 AutoFetch。
