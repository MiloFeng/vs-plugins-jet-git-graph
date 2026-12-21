# JetGit Graph Support / 支持说明

## English

Before reporting an issue, confirm that:

1. You have opened a **trusted local folder** containing a valid Git repository in VS Code Desktop (`1.100.0+`). Restricted Mode, virtual workspaces, and VS Code for the Web are not supported.
2. The built-in `vscode.git` extension is enabled and a working Git binary (`2.30+` recommended) is installed.

### Common Questions

- **Push unavailable or rejected?** Finish any active Git operation and check that the selected local branch has a remote with a single push URL. Fetch and reopen the preview after changes. Identical tips need no push. If behind, inspect the remote commits before integrating changes.
- **Push succeeded but upstream setup was skipped?** Check the bell for details. Verify the target, fetch refspec and existing upstream before changing tracking settings. You do not need to push the same commit again.
- **Conflict confirmation expired?** Inspect the current Git operation and working tree. Reopen the conflict queue to confirm the intended action.

- **Cannot see the bottom Git panel or status bar entries?** Ensure the workspace is trusted and run **JetGit: 打开分支图** from the Command Palette.
- **AutoFetch did not run?** AutoFetch pauses automatically while conflicts, `.git/index.lock`, or in-progress merge/rebase/cherry-pick/revert operations exist. Background failures are skipped silently — click **Fetch** manually to inspect redacted diagnostics.
- **3-Way Merge Editor asks you to resolve in VS Code's native editor?** The 3-way editor handles regular UTF-8 text files (up to 2 MB per side, 3,000 hunks). Isolated CR (`\r`), binary files, symlinks, or complex renames are safely routed to native Source Control to avoid data corruption.
- **Cherry-Pick resolved with no staged changes?** The conflict queue automatically offers **Skip Empty Commit**; verify unstaged changes before skipping.
- **Need to delete a file in a modify/delete conflict?** Choose **Accept Left Delete / Accept Right Delete** to unlink and stage the deletion cleanly.

For feedback, post in Marketplace Q&A with your VS Code version, OS, Git version, JetGit Graph version, minimal reproduction steps, and expected behavior. Use fictional repositories only — never share private source code, private remote URLs, local paths, emails, or tokens.

---

## 简体中文

遇到问题时，请先确认：

1. 当前窗口打开的是**受信任的本地文件夹**且包含有效 Git 仓库（不支持受限模式、虚拟工作区与网页版）。
2. VS Code 内置的 `vscode.git` 扩展已启用，本机已安装可用的 Git（建议 `2.30+`）。

### 常见问题

- **推送不可用或被拒绝**：先完成进行中的 Git 操作，确认已选择本地分支且目标远端只有一个推送地址。状态变化后请 Fetch 并重新打开预览。两端提交相同时无需推送，本地落后时请先查看远端提交再整合变更。
- **推送成功却提示未自动绑定上游**：点击铃铛查看详情，核对目标分支、Fetch 范围和已有上游后再调整跟踪设置。无需重复推送同一提交。
- **冲突确认已过期**：请检查当前 Git 操作与工作区内容，重新打开冲突队列，确认要处理的操作。

- **底部没有看到 Git 面板或状态栏入口**：请确认已信任当前工作区，并通过命令面板运行「JetGit: 打开分支图」。
- **自动 Fetch 没有触发**：当仓库存在未解决冲突、`.git/index.lock` 锁文件，或正处于合并/变基/优选/还原过程中时，AutoFetch 会自动暂停；后台拉取失败会静默跳过，可点击 **Fetch** 手动触发查看脱敏错误信息。
- **三栏合并器提示改用原生编辑器处理**：三栏合并器仅处理普通 UTF-8 文本（单侧上限 2 MB、变更块上限 3,000 个），含孤立 CR（`\r`）、二进制文件、符号链接或复杂重命名文件会自动拦截以防损坏数据。
- **Cherry-Pick 解决冲突后没有新增改动**：冲突列表会自动提供「跳过空提交」恢复项，确认无遗漏改动后即可跳过并继续。
- **修改/删除冲突需要删除文件**：在冲突列表或三栏合并器中选择「接受左侧删除 / 接受右侧删除」并确认，扩展会删除文件并暂存删除状态。

如需反馈，可在市场页面 Q&A 提交 VS Code 版本、操作系统、Git 版本、JetGit Graph 版本、最小复现步骤与预期结果。请仅使用虚构仓库，切勿公开提交真实源码、私有仓库地址、本地路径、邮箱或访问令牌。
