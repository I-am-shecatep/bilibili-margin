# Gitee 自动镜像配置指南

仓库已预置 GitHub → Gitee 自动镜像管线，用于同步代码分支（`main`、`dev`）、版本标签（`v*`）以及正式版 Release 安装包（`margin.zip`、`margin-firefox.zip` 与更新说明）。

- 未配置 Gitee 凭据时，所有新增工作流步骤都会**自动跳过并返回退出码 `0`**，不会影响现有构建与发布。
- 本配置仅在 GitHub Actions 侧运行，不修改扩展运行时代码、清单权限或内置更新器白名单。

---

## 三步启用操作

### 第一步：注册/登录 Gitee 并新建纯空公开仓库

1. 打开 [Gitee](https://gitee.com/) 注册或登录账号。
   - 提示：如果访问 `gitee.com` 时出现登录态异常、反复跳转或验证码加载异常，建议先清理浏览器中 `gitee.com` 的 Cookie，或使用无痕/隐私窗口完成登录。
2. 点击右上角「+」→「新建仓库」：
   - **仓库名称**：`bilibili-margin`
   - **开源/私有**：选择 **公开**
   - **初始化选项**：**全部不要勾选**（不要生成 `README`、`.gitignore`、开源许可证或任何模板文件），保持为一个纯空仓库，避免首轮同步分支时出现提交历史冲突。

### 第二步：生成 Gitee 私人令牌（Personal Access Token）

1. 进入 Gitee 右上角头像 → **设置** → **安全设置** → **私人令牌** → **生成新令牌**。
2. 填写令牌描述（例如 `github-mirror-sync`），权限**仅需勾选 `projects`**。
3. 提交后立即复制保存生成的令牌（页面关闭后将无法再次查看）。

### 第三步：在 GitHub 配置凭据并一键完成首轮同步

1. 打开 GitHub 仓库的 **Settings → Secrets and variables → Actions**：
   - 在 **Secrets（Repository secrets）** 中新建：
     - `GITEE_TOKEN`：填入第二步生成的 Gitee 私人令牌
   - 在 **Variables（Repository variables）** 中新建（推荐放 Variables，方便日后直接核对；工作流同样兼容读取 Secrets）：
     - `GITEE_REPO`：填入 `<你的Gitee用户名>/bilibili-margin`（若个人空间地址与登录名不同，请以 Gitee 仓库浏览器地址栏中的路径为准）
2. 进入 GitHub 仓库的 **Actions → `gitee-mirror` → Run workflow**：
   - 保持 `release_tag` 留空、勾选同步 Release，直接点击 **Run workflow**。
   - 首次运行会自动完成两件事：
     1. 将 `main`、`dev` 分支以及全部 `v*` 标签推送到 Gitee；
     2. 自动拉取当前最新 GitHub Release（如标签 `v0.70.44` / 标题 `v0.7.44`）的正文与 `margin.zip`、`margin-firefox.zip` 安装包，同步发布到 Gitee Releases。
   - 如需补发其他历史版本，可在 `release_tag` 中填入具体标签（例如 `v0.70.44`）再次手动运行；脚本支持幂等重跑，会复用已有 Release 并更新同名附件。

---

## 日常自动同步机制

配置完成后，无需再手动操作：

| 触发时机 | 执行工作流 | 同步内容 |
| --- | --- | --- |
| 推送 `main` 或 `dev` 分支 | `.github/workflows/gitee-mirror.yml` | 同步 `main`、`dev` 分支及 `v*` 标签到 Gitee |
| 推送 `v*` 版本标签 | `.github/workflows/gitee-mirror.yml` + `.github/workflows/build.yml` | 推送对应标签，并在构建打包后自动将 `margin.zip`、`margin-firefox.zip` 与 `release-notes.md` 发布到 Gitee Releases |
| 手动触发 `gitee-mirror` | `.github/workflows/gitee-mirror.yml` | 同步代码分支/标签，并可按需补发最新或指定 `release_tag` 的 Release 安装包 |

> 安全说明：工作流使用临时 `GIT_ASKPASS`（`chmod 700` 并在退出时清理）与标准请求头传递令牌，不会把 `GITEE_TOKEN` 写入 git remote URL、命令行参数或错误日志中。

---

## 启用后在 README 补充国内镜像入口（模板）

请在确认 Gitee 仓库主页与 Releases 安装包均可正常访问和下载后，再将**真实 Gitee 地址**补充回 README（在此之前不要写入占位链接），随后即可关闭 [#276](https://github.com/jiuyang5354/bilibili-margin/issues/276)。

可在 [`README.md`](../README.md) 顶部链接行或「快速开始」段落按如下格式补充（请将 `<你的Gitee用户名>` 替换为实际仓库路径）：

```markdown
- 国内镜像（Gitee Releases）：[`margin.zip`](https://gitee.com/<你的Gitee用户名>/bilibili-margin/releases/latest)（更新同步自 GitHub Releases）
```

如同步维护英文/日文说明，也可在 [`README.en.md`](../README.en.md) 与 [`README.ja.md`](../README.ja.md) 的对应下载说明处补充 Gitee 镜像仓库链接。
