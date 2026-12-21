# JetGit Graph

**Visual Git branch graph, targeted branch operations, editable 3-way conflict merge editor, and configurable AutoFetch — integrated into the VS Code bottom panel.**

**在 VS Code 底部面板查看多泳道 Git 分支图，支持双入口定向分支操作、可编辑三栏冲突合并器与可配置自动 Fetch。**

[English](#english) · [简体中文](#简体中文) · [安装扩展 / Install from Marketplace](https://marketplace.visualstudio.com/items?itemName=MiloFeng.jetgit-graph)

---

<a id="english"></a>

## English

### Overview

Switching branches, inspecting commit history, and resolving merge conflicts shouldn't require bouncing between terminals and sidebars. **JetGit Graph** brings a three-column commit graph, two-step targeted branch menus, an editable CodeMirror-powered 3-way conflict merger, and configurable AutoFetch into VS Code's bottom **Git** panel and status bar, automatically matching your light or dark theme.

> **UI Language Note**: Panel labels, context menus, and command titles inside the extension UI are currently in Simplified Chinese (`Git`, `打开分支图`, `分支操作`, `处理冲突`).

### Key Features

- **Three-Column Git Branch Graph & Native Diff** — Filter branches (`全部 / HEAD / 本地 / 远程`) on the left, browse the graph with an author filter and message or hash search in the center, and inspect changed files as a directory tree on the right. Click any file to open VS Code's native read-only Diff view (up to 2 MB per side). Multi-repo workspaces can switch active repositories via the top-left selector.
- **Two-Entry Targeted Branch & Commit Actions** — Launch branch actions from either the status bar or the panel's top-right branch popover: pick a target branch, then choose **Checkout**, **Merge into Current**, **Rebase Current onto Target**, or **Create & Checkout New Branch**. Right-click commits for **Cherry-Pick**, **Reset (Soft / Mixed / Hard)**, **Revert**, **New Branch**, or **Copy Hash** — with modal confirmation on high-risk actions and `reset --hard`.
- **Editable 3-Way Conflict Merge Editor** — When Merge, Rebase, Cherry-Pick, or Revert conflicts occur, open the conflict queue from the status bar warning, panel button, or **JetGit: 处理冲突**. Compare stage 2 (left / Ours) vs. stage 3 (right / Theirs) around an editable center result pane with syntax highlighting, ordered dual-side accept (`»` / `«`), ignore (`×`), confirm (`✓`), non-conflicting auto-apply, undo/redo, line-ending preservation (LF/CRLF), modify/delete conflict protection, empty cherry-pick skip recovery, and pre-write overwrite checks.
- **Manual & Configurable AutoFetch** — Trigger `git fetch` manually anytime, or let background `git fetch --prune` (never pulls) run on a configurable interval (default **10 minutes**). Automatically pauses while conflicts, `.git/index.lock`, or in-progress merge/rebase/cherry-pick/revert operations are active.

### Step-by-Step Workflow

1. **Explore History & Inspect Native Diffs**
   - Open a trusted local Git repository in VS Code Desktop and switch to the bottom **Git** panel (or run **JetGit: 打开分支图** from the Command Palette).
   - Filter by branch or author and search loaded commits by message or hash. Click any file in the right-hand tree to inspect its native read-only Diff.

   ![JetGit Graph Three-Column Commit Graph and Changed Files Tree](assets/01-git-graph.png)

2. **Run Targeted Branch & Commit Operations**
   - Click the branch indicator in the VS Code status bar or panel top-right (or run **JetGit: 分支操作**), select a local/remote branch, and choose Checkout, Merge, Rebase, or New Branch.
   - In the left tree, select one branch and Cmd-click (macOS) or Ctrl-click (Windows/Linux) another. Right-click either selected branch and choose **比较分支** to see commits unique to the first selection above and the second below. Each pane loads 250 commits at a time. Filter loaded commits by text, hash, author or date. Enter a repository-relative path to reload that history. Select a commit to inspect its files and open a diff. Close with × and reopen to compare updated tips. The separate file comparison runs from the first selection to the second. Working tree comparison uses saved tracked files, including staged changes.
   - Right-click a commit to browse files, export a patch, compare with local files, copy context to the clipboard, create a tag, or navigate parents and loaded children.
   - Undo keeps the latest commit staged. Fixup and Squash create staged-content commits for a subsequent interactive rebase with autosquash. Older commit messages use Git’s sequence editor in the integrated terminal. History changes require a linear range. Push targets the configured upstream through the selected commit and never forces an update.

   ![JetGit Graph Two-Step Targeted Branch Menu](assets/02-branch-actions.png)

3. **Resolve Conflicts in the Editable 3-Way Merge Editor**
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

### 核心功能

- **三栏分支图与原生 Diff**：左侧按「全部 / HEAD / 本地 / 远程」筛选分支；中间展示多泳道彩色提交图，支持按作者、关键词或哈希过滤已加载提交；右侧以目录树展示变更文件与提交信息，单击即可打开 VS Code 原生只读 Diff（单侧上限 2 MB）。多仓库工作区可在左上角下拉框切换目标仓库。
- **双入口定向分支与提交操作**：状态栏分支入口与面板右上角分支弹窗均支持两步式操作：先选目标分支，再选择「签出」「合并到当前分支」「将当前分支变基到目标」或「从该分支新建并签出」。提交列表右键支持 **Cherry-Pick（优选）**、**Reset（Soft / Mixed / Hard）**、**Revert（还原）**、基于提交新建分支与复制哈希；高风险操作与 `reset --hard` 均配有模态二次确认。
- **可编辑的三栏冲突合并器**：发生 Merge、Rebase、Cherry-Pick 或 Revert 冲突时，可从状态栏警告、面板按钮或命令 **JetGit: 处理冲突** 进入。左侧为索引阶段 2（变基时为基线），右侧为阶段 3（变基时为重放提交），中栏支持直接编辑与语法着色；支持按点击顺序采纳双侧（`»` / `«`）、忽略（`×`）、确认手动块（`✓`）、应用非冲突变更、全部接受左/右侧与撤销重做；完整保护 LF/CRLF 换行规则、修改/删除冲突、空优选跳过恢复与写入前防覆盖校验。
- **手动与可配置自动 Fetch**：默认每 **10 分钟** 对当前仓库执行 `git fetch --prune`（不执行 Pull），可通过状态栏 **AutoFetch** 或设置随时启停与调整间隔；仓库处于冲突、索引锁或进行中的合并/变基/优选/还原状态时自动暂停。

### 分步操作指南

1. **查看分支图与提交变更**
   - 在 VS Code 桌面版打开受信任的本地 Git 仓库，切换至底部 **Git** 面板（或运行命令 **JetGit: 打开分支图**）。
   - 在左侧筛选分支，在顶部按作者筛选，或输入关键词、哈希搜索已加载的提交。选中提交后，单击右侧文件即可打开原生只读 Diff。

   ![JetGit Graph 三栏分支图与变更文件树](assets/01-git-graph.png)

2. **双入口执行定向分支与提交操作**
   - 点击状态栏分支项或面板右上角分支按钮（或运行 **JetGit: 分支操作**），先搜索目标分支，再选择签出、合并、变基或新建分支。
   - 左侧选一个分支，再按住 ⌘（Windows/Linux 用 Ctrl）点击另一个。右键点击任一已选分支，选择「比较分支」，上栏列出先选分支独有的提交，下栏列出后选分支独有的提交。两栏各按 250 条加载。文本、哈希、用户和日期筛选已加载的提交，输入仓库相对路径并按回车可重新查询该路径的历史。点击提交查看右侧详情，点击文件打开 Diff。比较固定在打开时的版本，点 × 返回分支图后可重新比较。选择「显示文件差异」可按先选到后选的方向直接查看 Diff。单分支右键可比较当前分支或工作树。工作树比较读取磁盘上已跟踪的文件，包含暂存改动，未保存的编辑和未跟踪文件不计入。
   - 提交右键可以浏览修订版文件、创建补丁、与本地比较、复制智能体上下文到剪贴板、新建标记、跳转到父提交或已加载的子提交。
   - 撤消最新提交会将改动保留在暂存区。Fixup 和压缩使用暂存内容生成待合入提交，再通过交互式变基自动整理。旧提交消息通过集成终端中的 Git 序列编辑器修改。改写历史仅支持线性范围。推送仅针对已配置的上游，截止到所选提交，不强推。

   ![JetGit Graph 双入口两步式定向分支菜单](assets/02-branch-actions.png)

3. **使用三栏合并器解决冲突**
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
