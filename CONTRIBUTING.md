# 贡献指南

感谢你对 MARGIN（澳间）的关注！本项目是一个基于 TypeScript 的 Edge / Chrome / Firefox 浏览器扩展（Manifest V3），欢迎任何形式的贡献。

## 开发环境要求

- Node.js 22（README 中说明的推荐版本）
- npm（随 Node.js 自带）

## 构建与运行

```bash
npm ci
npm run build
```

构建结果位于 `dist/` 目录，可直接作为"解压扩展包"方式加载到浏览器中进行调试（Chrome/Edge 打开 `chrome://extensions` 或 `edge://extensions`，开启开发者模式，加载 `dist/` 目录）。

每次给维护者交付新的本地试用包时，以上一次交付的版本为基准递增末位版本号，同步更新扩展显示版本、清单版本、npm 包与锁文件，并在更新日志中记录试用内容。

打包发布用的 zip 文件：

```bash
npm run pack
```

该命令会生成 `margin.zip`，用于浏览器扩展商店提审或手动安装。

## 提交前自查清单

- [ ] 代码可以通过 `npm run build` 正常构建，无报错
- [ ] 本地在浏览器中加载 `dist/` 目录验证功能是否符合预期（首页/搜索/视频页等相关改动需手动验证对应页面）
- [ ] 没有引入不必要的新依赖或网络请求
- [ ] 改动涉及隐私/权限变化时，同步更新 `README.md` / `SECURITY.md` 相关说明
- [ ] Commit message 清晰描述改动内容

## 代码规范

项目使用 TypeScript、CSS 以及 Shadow DOM 实现页面模块，构建基于 Vite。目前未发现仓库内公开的 lint/format 配置文档，建议：

- 遵循现有代码的文件组织和命名风格；
- 新增模块尽量保持与现有 Shadow DOM 封装方式一致，避免污染 Bilibili 原生页面的全局样式/脚本；
- 涉及 service worker 的改动需格外注意生命周期和权限范围。

## 如何提 Issue / PR

1. 提 Issue 前请先搜索是否已有相同反馈，避免重复。
2. Bug 报告请使用仓库提供的 Issue 模板，尽量提供浏览器类型/版本、复现步骤和截图。
3. 提交 PR 前请确保已完成上面的"提交前自查清单"。
4. PR 描述中请关联对应的 Issue（如有），并说明改动的动机和影响范围。
