# JetGit Graph Privacy Notice / 隐私说明

## English

Inside a trusted local workspace, JetGit Graph reads local Git repository metadata (branches, commit logs, author names/emails, changed file lists, diff text, and Git index stages of conflicted files) solely to render the branch graph, open read-only Diff views, and perform user-initiated Git operations or 3-way conflict resolution.

All Git commands run directly through the local Git executable (preferring the path provided by VS Code's built-in `vscode.git` extension) without shell interpolation. Write operations modify only the active repository after user action/confirmation. Background AutoFetch runs `git fetch --prune` every 10 minutes by default against your configured Git remotes and can be disabled anytime via the status bar or settings.

Copying agent context places the commit ID, message and changed paths on the clipboard. It does not contact an agent. Exported patches and new worktrees are written to the selected location. Explicit pull and push actions contact the selected remote or configured upstream. Interactive rebase uses Git in the integrated terminal.

The notification timeline is held in extension host memory across repositories in the same session. It can show local paths, branch names, commit IDs and diagnostic messages. Clear it with **全部清除** or reload the window. Review the timeline before sharing screenshots. Push previews read local Git data, including remote-tracking refs. Fetch explicitly to refresh those refs.

JetGit Graph strips `GIT_TRACE*` and `GIT_CURL_VERBOSE` from child processes and redacts URLs, credentials, query strings, and auth headers in displayed Git diagnostics. No telemetry, analytics, or ads are included, and no repository data is uploaded to developer or third-party servers. Use fictional repositories before taking screenshots or sharing bug reports.

---

## 简体中文

在受信任的本地工作区中，JetGit Graph 仅读取当前打开 Git 仓库的本地信息（分支、提交日志、作者姓名与邮箱、变更文件列表、差异文本以及冲突文件的索引阶段内容），用于展示分支图、打开原生只读 Diff 以及执行用户触发的 Git 操作或三栏冲突合并。

所有 Git 操作均通过本机 Git 可执行文件（优先使用 VS Code 内置 `vscode.git` 提供的绝对路径）直接执行，不进行 Shell 拼接。写操作仅在用户触发/确认后作用于当前所选仓库；后台 AutoFetch 默认每 10 分钟执行 `git fetch --prune`，仅按本地 Git 配置访问对应远端，可随时在状态栏或设置中关闭。

复制智能体上下文会将修订号、提交消息和变更路径写入剪贴板，不会自动联系智能体。补丁和新工作树写入用户选择的位置。手动拉取和推送会访问所选远端或已配置的上游。交互式变基在集成终端中运行 Git。

通知时间线存放在扩展宿主内存中，同一会话内跨仓库显示，可能包含本地路径、分支名、提交编号和诊断信息。点击「全部清除」或重载窗口即可清空。分享截图前请检查通知内容。推送预览读取本地 Git 数据，包括远端跟踪引用，可通过 Fetch 更新。

JetGit Graph 会清理子进程中的 `GIT_TRACE*` 与 `GIT_CURL_VERBOSE` 环境变量，并对界面展示的 Git 诊断错误中的协议地址、凭据、Query 参数与认证头做脱敏处理。本版本未集成任何遥测、统计或广告，不向开发者或第三方上报源码、路径、历史或凭据。制作截图、录屏或反馈问题前请务必使用虚构仓库数据。
