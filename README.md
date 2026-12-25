# JetGit Graph

**Explore Git history, compare branches, preview pushes and resolve conflicts in VS Code’s bottom Git panel.**

**在 VS Code 底部 Git 面板浏览提交历史、比较分支、预览推送并解决冲突。**

[English](#english) · [简体中文](#简体中文) · [安装扩展 / Install from Marketplace](https://marketplace.visualstudio.com/items?itemName=MiloFeng.jetgit-graph)

---

<a id="english"></a>

## English

### Overview

Switching branches, inspecting commit history, and resolving merge conflicts shouldn't require bouncing between terminals and sidebars. **JetGit Graph** brings a three-column commit graph, two-step targeted branch menus, an editable CodeMirror-powered 3-way conflict merger, and configurable AutoFetch into VS Code's bottom **Git** panel and status bar, automatically matching your light or dark theme.

> **UI Language Note**: Panel labels, context menus, and command titles inside the extension UI are currently in Simplified Chinese (`Git`, `打开分支图`, `分支操作`, `处理冲突`).

### New in 3.0.0

1. Run **JetGit: 处理冲突** and search by file name or path. Double-click a text conflict to open the three-way editor. For binary or large files, choose a side directly.
2. Select files with Ctrl/Cmd or Shift and right-click the selection to accept one side. **Right-clicking the unresolved group applies to all unresolved files, including those hidden by the search.**
3. Review the deletion and overwrite counts before staging. Check the results for skipped files and backup warnings. Once all conflicts are resolved, review all staged changes and choose whether to continue.

### Push previews and notifications in 2.0.0

#### Review a push before sending it

1. Run **Fetch** to refresh remote-tracking branches. In the branch tree or picker, open a local branch’s menu and choose **推送…**. You can push without checking out that branch.
2. Choose the remote and click the underlined target to edit it. Select a commit to see its files or the branch row to see all changes. Click a file for a read-only Diff. The list shows up to 250 commits. The push includes the complete history needed for the target, without tags.
3. Check the destination and click **推送**. For a new remote branch, JetGit tries to set an upstream only when none is configured and the tracking ref matches. A warning about upstream setup can follow a successful push.

![Branch push preview with destination, outgoing commits and file changes](assets/06-push-preview.png)

**Rewriting remote history can discard other people’s commits.** If the local branch is behind, the regular push button is disabled. The arrow menu offers **强制推送** with a separate confirmation. Git checks the target against the remote-tracking revision from the preview using an explicit `--force-with-lease`. A mismatch stops the update. Fetch and review the new history before deciding whether to try again. The commit menu’s **推送此前所有提交…** remains fast-forward only.

#### Check the outcome

Click the bell to switch the right pane between commit details and a session timeline of successes, warnings and failures across repositories. Choose **全部清除** to clear it. Background AutoFetch stays silent.

![Session timeline of push, fetch and conflict results](assets/07-notifications.png)

Branch names, tags, commit messages, worktree paths and AutoFetch intervals now use in-panel dialogs. Press **Enter** to submit valid input. Holding the key or composing text with an input method does not submit. If the active conflict operation changes, reopen the confirmation before continuing or aborting.

### Key Features

- **Three-Column Git Branch Graph & Native Diff** — Browse `全部 / HEAD` and clean `本地 / 远程` branch groups on the left, explore the multi-lane commit graph with author filtering and text/hash search in the center, and inspect changed files as a directory tree on the right. Click any file to open VS Code's native read-only Diff view (up to 2 MB per side). Multi-repo workspaces can switch active repositories via the top-left selector.
- **Unified Searchable Branch Picker & Targeted Actions** — Open the shared searchable branch picker from either the status bar or the panel's top-right branch button, with built-in **Fetch** and per-remote grouping (including remote names containing slashes). Hover or select any branch to run **Checkout**, **Checkout & Rebase**, **Pull (Merge / Rebase)**, **Merge into Current**, **Rebase Current onto Target**, **New Branch**, **New Worktree**, **Compare with Current / Working Tree**, or **Delete Local Branch** — with branch write operations safely disabled during conflicts or active Git operations.
- **Dual-Branch Stacked Comparison & Working Tree Diff** — Select one branch in the left tree and `Cmd`-click (macOS) or `Ctrl`-click (Windows/Linux) another, then right-click either selected branch to **Compare Branches (比较分支)** in two stacked panes or **Show File Diff (显示文件差异)**. Each pane loads 250 commits at a time with independent text/hash, author, date, and repository-relative path filters (supporting both `/` and `\`), full changed-file trees, commit details, and error-preserving reload.
- **Branch push preview** — Select a destination, inspect commits and files, then push the exact revision you reviewed. Existing upstream settings are preserved.
- **Session notifications** — The bell replaces commit details with operation results across repositories. Clear the timeline manually or reload the extension host. Silent AutoFetch is excluded.
- **Grouped Commit Context Menu & Safe Push** — Right-click any commit for **Copy Hash**, **Copy Agent Context**, **Create Patch**, **Cherry-Pick**, **Checkout Revision**, **Browse Repository at Revision**, **Compare with Local**, **Reset (Soft / Mixed / Hard)**, **Revert**, **Undo**, **Reword**, **Fixup**, **Squash**, **Drop**, **Interactive Rebase**, **Push Up to Commit** (fast-forward only, supports merge history, never force-pushes), **New Branch**, **New Tag**, and **Parent / Child Navigation** — with modal confirmation on high-risk actions.
- **Editable 3-Way Conflict Merge Editor** — When Merge, Rebase, Cherry-Pick, or Revert conflicts occur, open the conflict queue from the status bar warning, panel button, or **JetGit: 处理冲突**. Compare stage 2 (left / Ours) vs. stage 3 (right / Theirs) around an editable center result pane with syntax highlighting, ordered dual-side accept (`»` / `«`), ignore (`×`), confirm (`✓`), non-conflicting auto-apply, undo/redo, line-ending preservation (LF/CRLF), modify/delete conflict protection, empty cherry-pick skip recovery, and pre-write overwrite checks.
- **Manual & Configurable AutoFetch** — Trigger `git fetch` manually anytime, or let background `git fetch --prune` (never pulls) run on a configurable interval (default **10 minutes**). Automatically pauses while conflicts, `.git/index.lock`, or in-progress merge/rebase/cherry-pick/revert operations are active.

### Step-by-Step Workflow

1. **Explore History & Inspect Native Diffs**
   - Open a trusted local Git repository in VS Code Desktop and switch to the bottom **Git** panel (or run **JetGit: 打开分支图** from the Command Palette).
   - Filter branches from the simplified `本地 / 远程` tree, filter by author, or search loaded commits by message or hash. Click any file in the right-hand tree to inspect its native read-only Diff.

   ![JetGit Graph Three-Column Commit Graph and Changed Files Tree](assets/01-git-graph.png)

2. **Use the Unified Branch Picker & Targeted Branch Operations**
   - Click the branch indicator in the VS Code status bar or panel top-right (or run **JetGit: 分支操作**), search across local and per-remote branch groups, trigger **Fetch** inline, and choose Checkout, Checkout & Rebase, Pull, Merge, Rebase, New Branch, New Worktree, Compare, or Delete.
   - Click the branch trigger again, click outside, or press `Esc` to dismiss the picker and its submenu cleanly. During conflicts or in-progress Git operations, mutating branch actions are automatically disabled.

   ![JetGit Graph Unified Searchable Branch Picker and Targeted Actions](assets/02-branch-actions.png)

3. **Compare Two Branches in Stacked Panes & Working Tree Diff**
   - In the left tree, select one branch and `Cmd`-click (macOS) or `Ctrl`-click (Windows/Linux) another. Right-click either selected branch and choose **比较分支** to view commits unique to the first selection above and the second below.
   - Each pane loads 250 commits at a time and offers independent text/hash, author, date, and repository-relative path filters (supports both `/` and `\`; enter `/` to clear). Select any commit to inspect its files and open a diff, or click **显示文件差异** to diff the two tips directly. Working tree comparison reads saved tracked files, including staged changes. Close with `×` and reopen to compare updated tips.

   ![JetGit Graph Dual-Branch Stacked Comparison View](assets/04-branch-compare.png)

4. **Run Grouped Commit Actions, History Editing & Safe Push**
   - Right-click a commit to browse repository files at that revision, export a patch, compare with local files, copy commit context to the clipboard, create a branch or tag, or navigate to parent and loaded child commits.
   - **Undo** keeps the latest commit's changes staged. **Fixup** and **Squash** create staged-content commits for a subsequent interactive rebase with autosquash. Older commit messages open Git's sequence editor in the integrated terminal. History rewrites require a linear range, while **Push Up to Commit** allows fast-forward pushes across merges to the configured upstream and never forces an update.

   ![JetGit Graph Grouped Commit Context Menu](assets/05-commit-actions.png)

5. **Resolve Conflicts in the Editable 3-Way Merge Editor**
   - When conflicts appear, click the status bar conflict indicator or run **JetGit: 处理冲突**.
   - Choose a quick one-side accept or open the 3-way merge editor: accept left/right in any order, edit the center pane freely, confirm manual blocks (`✓`), and click **应用并标记已解决 (Apply & Mark Resolved)**.
   - During a rebase, the left pane shows the new base and the right pane shows the commit being replayed. Applying the result writes and stages the file. Check all staged changes before continuing.

   ![JetGit Graph Editable 3-Way Conflict Merge Editor](assets/03-three-way-merge.png)

   *Screenshots rendered from a fictional demo repository using JetGit Graph's real UI.*

### Keyboard Shortcuts & Configuration

> **Zero Default Shortcut Conflicts**: JetGit Graph ships with **no default global keybindings**, so it never overrides your existing VS Code or Git shortcuts. You can bind any of its 5 commands in seconds.

#### Method 1: Bind Shortcuts via Keyboard Shortcuts UI

1. Open **Keyboard Shortcuts**: press `Cmd+K Cmd+S` (macOS) or `Ctrl+K Ctrl+S` (Windows/Linux), or run `Preferences: Open Keyboard Shortcuts`.
2. Search for `JetGit` to find the five commands.
3. Double-click any command and press your preferred key combination.

#### Method 2: Recommended `keybindings.json` Snippet

Open Command Palette → `Preferences: Open Keyboard Shortcuts (JSON)` and add any bindings you want:

```json
[
  {
    "key": "cmd+alt+g",
    "command": "jetgit.show",
    "when": "isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "cmd+alt+b",
    "command": "jetgit.branch",
    "when": "isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "cmd+alt+m",
    "command": "jetgit.conflicts",
    "when": "isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "ctrl+alt+g",
    "command": "jetgit.show",
    "when": "!isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "ctrl+alt+b",
    "command": "jetgit.branch",
    "when": "!isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "ctrl+alt+m",
    "command": "jetgit.conflicts",
    "when": "!isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  }
]
```

#### Command & In-Panel Shortcut Reference

| Action | Command ID / Context | Default Binding | Notes |
| --- | --- | --- | --- |
| Open Git Branch Graph | `jetgit.show` | Unbound (customizable) | Focuses bottom **Git** panel |
| Targeted Branch Operations | `jetgit.branch` | Unbound (customizable) | Same workflow as status bar / panel menu |
| Manual Fetch | `jetgit.fetch` | Unbound (customizable) | Runs fetch for active repository |
| Configure AutoFetch | `jetgit.auto` | Unbound (customizable) | Toggle or change interval |
| Open Conflict Queue | `jetgit.conflicts` | Unbound (customizable) | Opens conflict resolution list & 3-way merger |
| Close Popover / Context Menu | Inside Branch Graph panel | `Esc` | Built-in panel shortcut |
| Undo / Redo | Inside 3-Way Merge Editor | `Cmd+Z` / `Cmd+Shift+Z` (`Ctrl+Z` / `Ctrl+Y`) | Also available via toolbar buttons |

#### Extension Settings (`settings.json`)

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `jetgit.autoFetch.enabled` | `boolean` | `true` | Periodically runs `git fetch --prune` for the active repository |
| `jetgit.autoFetch.intervalMinutes` | `number` | `10` | AutoFetch interval in minutes (`1` – `35791`) |

### Scope, Limits & Privacy

- **Environment**: VS Code Desktop `1.100.0+` (`1.x`) in trusted local folders with the built-in `vscode.git` extension enabled (Git `2.30+` recommended). Not supported in VS Code for the Web, virtual workspaces, or Restricted Mode.
- **3-Way Merger Bounds**: Designed for regular UTF-8 text files (up to **2 MB** per side and **3,000** hunks). Files with isolated CR (`\r`), binary files, symlinks/hardlinks, complex renames, or oversized files are safely routed to VS Code's native Source Control editor.
- **Privacy & Security**: Executes local Git commands directly without shell interpolation, strips `GIT_TRACE*` / `GIT_CURL_VERBOSE`, and redacts URLs, credentials, query strings, and auth headers in displayed diagnostics. No telemetry or ads; AutoFetch connects only to your configured Git remotes. Full details in `PRIVACY.md`.

### Development

Use Node.js 22 or later, npm and Git. Run `npm ci`, then `npm test` to type-check, bundle and test against temporary Git repositories. For browser tests, install Chromium with `npx playwright-core install chromium` and run `npm run test:web`. Run `npm run package` to create a local VSIX in the project root.

### Third-Party Notices & License

- Embedded editor component notices (CodeMirror 6, etc.) are included in `NOTICE.txt`.
- Licensed under the **MIT License**. See [LICENSE](LICENSE) (`LICENSE.txt` in the VSIX).

---

<a id="简体中文"></a>

## 简体中文

### 简介

切分支、看提交图、解决合并冲突时，不必在终端与多个侧边栏间反复切换。**JetGit Graph** 将三栏彩色提交图、双入口定向分支操作、基于 CodeMirror 6 的可编辑三栏冲突合并器以及可配置自动 Fetch 整合进 VS Code 底部 **Git** 面板与状态栏，界面自动跟随当前深浅色主题。

### 3.0.0 新功能

1. 运行 **JetGit: 处理冲突**，按文件名或路径搜索。双击文本冲突可打开三栏编辑器，二进制文件或大文件可直接接受一侧。
2. 按住 Ctrl/Cmd 或 Shift 多选文件，右键接受一侧。**右键「未解决」分组执行「全部接受」会处理所有未解决文件，包括搜索隐藏项。**
3. 暂存前核对删除和覆盖数量，处理后查看跳过项及备份提示。解决全部冲突后，检查暂存区，再决定是否继续。

### 2.0.0 的推送预览与通知

#### 推送前先检查提交和文件

1. 点击 **Fetch** 更新远端跟踪分支。在分支树或分支选择器中打开本地分支菜单，选择「推送…」。无需先切换到该分支。
2. 选择远端，点击带下划线的目标分支名即可修改。选中一条提交查看对应文件，点击分支行返回全部变更，点击文件打开只读 Diff。列表最多预览 250 条提交，实际推送包含目标所需的完整历史，不附带标签。
3. 核对目标后点击「推送」。新建远端分支时，只有在本地未配置上游且跟踪引用匹配的情况下，才会尝试绑定上游。若收到「未自动绑定上游」警告，远端推送已成功。

![推送预览中的目标分支、待推送提交与变更文件](assets/06-push-preview.png)

**改写远端历史可能丢失他人的提交。** 本地分支落后时，普通推送按钮禁用。确需回退远端时，可从下拉菜单选择「强制推送」并单独确认。Git 使用显式 `--force-with-lease` 校验预览时的远端跟踪版本，目标不符就会拒绝更新。请先 Fetch 并重新核对历史，再决定是否重试。提交右键菜单中的「推送此前所有提交…」仍然只允许快进推送。

#### 查看操作结果

点击铃铛，在右侧切换提交详情与本次会话的通知时间线。这里汇总各仓库的成功、警告和失败记录，点击「全部清除」可清空。后台 AutoFetch 保持静默。

![会话通知时间线中的推送、Fetch 和冲突处理结果](assets/07-notifications.png)

新建分支或标签、编辑提交消息、填写工作树路径和调整 AutoFetch 间隔时，均可在面板弹窗中按 **Enter** 提交有效输入。输入法组词和长按回车不会误提交。若冲突处理期间 Git 操作已切换，请重新打开确认框，再决定继续或中止。

### 核心功能

- **三栏分支图与原生 Diff**：左侧采用精简的「全部 / HEAD」与「本地 / 远程」分组浏览分支；中间展示多泳道彩色提交图，支持按作者、关键词或哈希过滤已加载提交；右侧以目录树展示变更文件与提交详情，单击即可打开 VS Code 原生只读 Diff（单侧上限 2 MB）。多仓库工作区可在左上角下拉框切换目标仓库。
- **双入口统一分支菜单与定向操作**：状态栏与面板右上角共用支持搜索、内置 **Fetch** 与按远端分组（兼容含斜杠的远端名称）的分支选择器；选中目标分支即可执行签出、签出并变基、使用合并/变基拉入、合并到当前分支、变基到目标分支、新建分支、新建工作树、比较当前分支/工作树或删除本地分支。冲突或进行中 Git 操作期间自动禁用分支写操作。
- **上下双栏分支比较与工作树差异**：在左侧分支树选中一个分支后，按住 `⌘`（Windows/Linux 按 `Ctrl`）选中第二个分支，右键任一已选分支即可进入「比较分支」上下双栏视图或「显示文件差异」。上下两栏各按 250 条分页加载，各自支持文本/哈希、用户、日期与仓库相对路径筛选（兼容 `/` 与反斜杠 `\`），支持独立查看提交文件树与详情，读取失败后保留错误与重试入口。
- **分支推送预览**：选择远端和目标分支，按提交检查文件差异。推送锁定预览时的提交，保留已有上游配置。
- **会话通知**：点击铃铛切换提交详情与跨仓库操作结果。记录保留在扩展进程内存中，可手动清空，重载扩展后清空。静默 AutoFetch 不写入通知。
- **分组提交右键菜单与安全推送**：提交右键按功能分组提供复制修订号、复制智能体上下文、创建补丁、优选（Cherry-Pick）、签出修订、在修订版中显示仓库、与本地比较、重置（Soft / Mixed / Hard）、还原、撤消、编辑提交消息、Fixup、压缩、删除提交、交互式变基、推送此前所有提交（支持含合并提交的快进推送，绝不强推）、新建分支/标记以及父子提交导航；高风险操作均配有二次确认。
- **可编辑的三栏冲突合并器**：发生 Merge、Rebase、Cherry-Pick 或 Revert 冲突时，可从状态栏警告、面板按钮或命令 **JetGit: 处理冲突** 进入。左侧为索引阶段 2（变基时为基线），右侧为阶段 3（变基时为重放提交），中栏支持直接编辑与语法着色；支持按点击顺序采纳双侧（`»` / `«`）、忽略（`×`）、确认手动块（`✓`）、应用非冲突变更、全部接受左/右侧与撤销重做；完整保护 LF/CRLF 换行规则、修改/删除冲突、空优选跳过恢复与写入前防覆盖校验。
- **手动与可配置自动 Fetch**：默认每 **10 分钟** 对当前仓库执行 `git fetch --prune`（不执行 Pull），可通过状态栏 **AutoFetch** 或设置随时启停与调整间隔；仓库处于冲突、索引锁或进行中的合并/变基/优选/还原状态时自动暂停。

### 分步操作指南

1. **查看分支图与提交变更**
   - 在 VS Code 桌面版打开受信任的本地 Git 仓库，切换至底部 **Git** 面板（或运行命令 **JetGit: 打开分支图**）。
   - 在左侧精简的「本地 / 远程」分支树中筛选分支，在顶部按作者筛选，或输入关键词、哈希搜索已加载提交。选中提交后，单击右侧文件即可打开原生只读 Diff。

   ![JetGit Graph 三栏分支图与变更文件树](assets/01-git-graph.png)

2. **双入口搜索分支与定向操作**
   - 点击状态栏分支项或面板右上角分支按钮（或运行 **JetGit: 分支操作**），可搜索本地与按远端分组的远程分支、直接触发 **Fetch**，并在子菜单中执行签出、签出并变基、拉取、合并、变基、新建分支/工作树、比较或删除分支。
   - 再次点击分支按钮、点击空白处或按 `Esc` 即可收起弹窗与子菜单；发生冲突或有进行中操作时自动禁用分支写操作。

   ![JetGit Graph 统一分支选择器与定向操作菜单](assets/02-branch-actions.png)

3. **上下双栏比较分支与工作树差异**
   - 左侧选一个分支，再按住 `⌘`（Windows/Linux 用 `Ctrl`）点击另一个，右键点击任一已选分支选择「比较分支」：上栏列出先选分支独有的提交，下栏列出后选分支独有的提交。
   - 两栏各按 250 条加载，各自支持文本、哈希、用户和日期筛选；输入仓库相对路径（支持 `/` 与反斜杠 `\`，输入 `/` 可清除）并按回车可重新查询该路径的历史。点击提交查看右侧变更与详情，点右上角「显示文件差异」可直接对比两个分支的文件差异，点 `×` 返回分支图后可重新比较最新提交。单分支右键还可比较当前分支或工作树（读取磁盘已跟踪文件，含暂存改动）。

   ![JetGit Graph 上下双栏分支比较视图](assets/04-branch-compare.png)

4. **分组提交操作、历史整理与安全推送**
   - 提交右键可以浏览修订版文件、创建补丁、与本地比较、复制智能体上下文到剪贴板、新建分支/标记，或跳转到父提交与已加载的子提交。
   - 撤消最新提交会将改动保留在暂存区；Fixup 和压缩使用暂存内容生成待合入提交，配合交互式变基自动整理；旧提交消息通过集成终端中的 Git 序列编辑器修改。改写历史仅支持线性范围；「推送此前所有提交」支持包含合并提交的快进推送至已配置上游，且绝不强推。

   ![JetGit Graph 分组提交右键操作菜单](assets/05-commit-actions.png)

5. **使用三栏合并器解决冲突**
   - 出现冲突后点击状态栏冲突提示或运行 **JetGit: 处理冲突**，可直接接受单侧，或打开三栏合并器逐块采纳左侧/右侧、在中栏自由编辑并点 `✓` 确认，最后点击 **应用并标记已解决**。
   - 变基时，左侧是新的基线，右侧是正在重放的提交。应用结果会写入并暂存该文件，继续前请检查全部暂存内容。

   ![JetGit Graph 可编辑三栏冲突合并器](assets/03-three-way-merge.png)

   *以上截图均基于虚构示例仓库，通过 JetGit Graph 真实界面渲染，不包含任何真实项目或个人数据。*

### 快捷键设置与配置说明

> **零默认快捷键冲突**：JetGit Graph **默认不占用任何全局快捷键**，不会覆盖你原有的 VS Code 或 Git 快捷键。你可以按以下方式为常用命令自由绑定快捷键。

#### 方式一：在「键盘快捷方式」界面绑定（推荐）

1. 打开 **键盘快捷方式**：macOS 按 `Cmd+K Cmd+S`，Windows / Linux 按 `Ctrl+K Ctrl+S`（或命令面板运行 `首选项: 打开键盘快捷方式`）。
2. 在搜索框输入 `JetGit`，即可列出全部 5 个命令。
3. 双击任意命令，按下你偏好的快捷键并回车保存。

#### 方式二：通过 `keybindings.json` 一键配置

在命令面板运行 `首选项: 打开键盘快捷方式 (JSON)`，按需加入以下常用绑定示例：

```json
[
  {
    "key": "cmd+alt+g",
    "command": "jetgit.show",
    "when": "isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "cmd+alt+b",
    "command": "jetgit.branch",
    "when": "isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "cmd+alt+m",
    "command": "jetgit.conflicts",
    "when": "isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "ctrl+alt+g",
    "command": "jetgit.show",
    "when": "!isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "ctrl+alt+b",
    "command": "jetgit.branch",
    "when": "!isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  },
  {
    "key": "ctrl+alt+m",
    "command": "jetgit.conflicts",
    "when": "!isMac && workspaceFolderCount > 0 && isWorkspaceTrusted && !isWeb"
  }
]
```

#### 命令与面板内快捷键速查表

| 操作 | 命令 ID / 生效范围 | 默认按键 | 说明 |
| --- | --- | --- | --- |
| 打开分支图 | `jetgit.show` | 未预设（可自定义） | 聚焦底部 **Git** 面板 |
| 定向分支操作 | `jetgit.branch` | 未预设（可自定义） | 打开两步式分支操作菜单 |
| 手动 Fetch | `jetgit.fetch` | 未预设（可自定义） | 对当前选中仓库执行 Fetch |
| 配置 AutoFetch | `jetgit.auto` | 未预设（可自定义） | 快速启停或修改拉取间隔 |
| 处理冲突 | `jetgit.conflicts` | 未预设（可自定义） | 打开冲突队列与三栏合并器 |
| 关闭弹窗 / 右键菜单 | 分支图面板内 | `Esc` | 面板内置快捷键 |
| 撤销 / 重做 | 三栏合并器中栏 | `Cmd+Z` / `Cmd+Shift+Z`（Win/Linux `Ctrl+Z` / `Ctrl+Y`） | 亦支持工具栏按钮操作 |

#### 扩展设置项（`settings.json`）

| 设置键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `jetgit.autoFetch.enabled` | `boolean` | `true` | 是否定时对当前仓库执行 `git fetch --prune` |
| `jetgit.autoFetch.intervalMinutes` | `number` | `10` | 自动 Fetch 间隔（分钟，范围 `1`–`35791`） |

### 支持范围、边界与隐私

- **运行环境**：适用于 VS Code `1.100.0` 及以上（1.x）桌面版、受信任的本地文件夹，依赖内置 `vscode.git` 扩展（建议 Git `2.30+`）；不支持网页版、虚拟工作区或受限模式。
- **三栏合并器边界**：面向普通 UTF-8 文本文件（单侧上限 **2 MB**、变更块上限 **3,000** 个）；含孤立 CR（`\r`）的文件、二进制文件、符号/硬链接、复杂重命名与超限文件将安全拦截并提示使用 VS Code 原生源代码管理处理。
- **隐私与安全**：通过本机 Git 子进程直接执行，无 Shell 拼接；剥离 `GIT_TRACE*` 与 `GIT_CURL_VERBOSE` 并对诊断错误中的凭据、协议地址与认证头脱敏；零遥测、无广告，AutoFetch 仅按本地 Git 配置访问对应远端。详见 `PRIVACY.md`。

### 本地开发

准备 Node.js 22 或更新版本、npm 和 Git。执行 `npm ci` 安装依赖，再运行 `npm test` 完成类型检查、构建和临时 Git 仓库测试。浏览器测试需先执行 `npx playwright-core install chromium`，再运行 `npm run test:web`。执行 `npm run package` 可在项目根目录生成本地 VSIX。

### 第三方组件与许可证

- 扩展内置第三方编辑器组件（CodeMirror 6 等）许可证与版权声明见包内 `NOTICE.txt`。
- JetGit Graph 采用 **MIT 许可证**，完整条款见 [LICENSE](LICENSE)（安装包内为 `LICENSE.txt`）。
