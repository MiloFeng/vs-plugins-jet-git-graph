# JetGit Graph Privacy Notice / 隐私说明

## English

Inside a trusted local workspace, JetGit Graph reads local Git repository metadata (branches, commit logs, author names/emails, changed file lists, diff text, and Git index stages of conflicted files) solely to render the branch graph, open read-only Diff views, and perform user-initiated Git operations or 3-way conflict resolution.

Local Git operations use the Git executable provided by VS Code when available. Deleting a branch on a local bare remote runs an additional transaction check in Git’s receiver. Background AutoFetch runs `git fetch --all --prune` every 10 minutes by default against your configured Git remotes and can be disabled anytime via the status bar or settings.

When you choose to delete a GitHub.com branch, JetGit requests a GitHub session from VS Code with the `repo` scope. Before confirmation it sends the repository and branch names to `api.github.com` to check the target and account. After confirmation it submits the repository ID, full ref and expected commit ID for a conditional deletion. The token stays out of the Webview and JetGit does not save it.

Copying agent context places the commit ID, message and changed paths on the clipboard. It does not contact an agent. Exported patches and new worktrees are written to the selected location. Explicit pull and push actions contact the selected remote or configured upstream. Interactive rebase uses Git in the integrated terminal.

The notification timeline is held in extension host memory across repositories in the same session. It can show local paths, branch names, commit IDs and diagnostic messages. Clear it with **全部清除** or reload the window. Review the timeline before sharing screenshots. Push previews read local Git data, including remote-tracking refs. Fetch explicitly to refresh those refs.

JetGit Graph strips `GIT_TRACE*` and `GIT_CURL_VERBOSE` from child processes and redacts URLs, credentials, query strings, and auth headers in displayed Git diagnostics. No telemetry, analytics, or ads are included, and JetGit does not send repository data to the extension developer. Use fictional repositories before taking screenshots or sharing bug reports.

---

## 简体中文

在受信任的本地工作区中，JetGit Graph 仅读取当前打开 Git 仓库的本地信息（分支、提交日志、作者姓名与邮箱、变更文件列表、差异文本以及冲突文件的索引阶段内容），用于展示分支图、打开原生只读 Diff 以及执行用户触发的 Git 操作或三栏冲突合并。

本地 Git 操作优先使用 VS Code 提供的 Git 可执行文件。删除本地裸远端上的分支时，插件会在 Git 接收端额外校验引用事务。后台 AutoFetch 默认每 10 分钟执行 `git fetch --all --prune`，仅按本地 Git 配置访问对应远端，可随时在状态栏或设置中关闭。

选择删除 GitHub.com 分支时，插件通过 VS Code 请求具有 `repo` 权限的 GitHub 会话。弹窗确认前，插件向 `api.github.com` 发送仓库名和分支名，核对目标与账户。确认后，插件提交仓库 ID、完整引用名和预期提交 ID，执行条件删除。插件不保存令牌，也不会将令牌传入 Webview。

复制智能体上下文会将修订号、提交消息和变更路径写入剪贴板，不会自动联系智能体。补丁和新工作树写入用户选择的位置。手动拉取和推送会访问所选远端或已配置的上游。交互式变基在集成终端中运行 Git。

通知时间线存放在扩展宿主内存中，同一会话内跨仓库显示，可能包含本地路径、分支名、提交编号和诊断信息。点击「全部清除」或重载窗口即可清空。分享截图前请检查通知内容。推送预览读取本地 Git 数据，包括远端跟踪引用，可通过 Fetch 更新。

JetGit Graph 会清理子进程中的 `GIT_TRACE*` 与 `GIT_CURL_VERBOSE` 环境变量，并对界面展示的 Git 诊断错误中的协议地址、凭据、Query 参数与认证头做脱敏处理。本版本未集成任何遥测、统计或广告，不向插件开发者上报源码、路径、历史或凭据。制作截图、录屏或反馈问题前请务必使用虚构仓库数据。
