# 文档站审计与目录草案

状态：暂缓，等功能基本稳定后再写；目录草案保留。

## 1. 现有 `packages/web` 审计

现状：

- Astro 5.7.13 + Starlight 0.34.3。
- `base: "/docs"`，`output: "server"`，Cloudflare adapter。
- 内容位于 `src/content/docs`，已有约 35 篇英文文档，并带 18 个语言目录。
- 侧边栏是上游官方文档结构：Usage / Configure / Develop。
- i18n 中间件按 cookie、Accept-Language 和 `/docs/:locale` 重定向。
- `astro:build:done` 会调用 `packages/opencode/script/schema.ts` 生成 config/tui schema。
- 主题和页面组件依赖 `toolbeam-docs-theme` 及上游品牌资源。

可复用：

- Starlight 的 MDX、搜索、代码高亮、侧边栏、i18n 机制。
- 现有的 `Head`、`Header`、`Footer`、`PageFrame`、`LanguageSelect` 组件思路。
- 现有文档的配置、provider、MCP、LSP 等通用内容，可作为二次整理素材。

不建议直接复用为本地文档站的原因：

- 现有内容面向官方发行版，安装方式是 npm/brew/install script，与本仓库“源码构建、独立维护”的目标不一致。
- 本地文档如果直接写进同一个 content tree，会和上游多语言目录、官方侧边栏混在一起，后续同步容易冲突。
- Cloudflare server output、SST 配置和 schema 生成 hook 会把本地文档绑定到上游部署链路。
- 本仓库新增的 Agent Teams、语义引擎、LAN/Tailscale、独立 server 等内容在现有侧边栏中没有位置。

结论：优先新建 `packages/docs`，复用 Astro + Starlight 技术栈和少量 UI 组件；先做静态站点，部署方式后定。暂不修改 `packages/web`。

## 2. 目标

- 面向本仓库用户，而不是上游官方用户。
- 覆盖“从源码到可用”的完整路径：环境、构建、安装、首次启动、日常使用、排障、更新。
- 内容与仓库脚本、`BUILD.md`、`specs/` 保持一致，避免文档和实际构建命令漂移。
- 先中文，结构上预留英文翻译；不承诺首版全量双语。

## 3. 目录草案

```text
packages/docs/
├── astro.config.mjs
├── package.json
├── src/
│   ├── assets/
│   ├── components/
│   │   ├── Header.astro
│   │   ├── Footer.astro
│   │   └── PageFrame.astro
│   ├── content/
│   │   └── docs/
│   │       ├── index.mdx
│   │       ├── start/
│   │       │   ├── prerequisites.mdx
│   │       │   ├── source-build.mdx
│   │       │   ├── first-run.mdx
│   │       │   └── configuration.mdx
│   │       ├── build/
│   │       │   ├── overview.mdx
│   │       │   ├── local.mdx
│   │       │   ├── backend-frontend-desk.mdx
│   │       │   ├── server.mdx
│   │       │   ├── desktop.mdx
│   │       │   └── semantic.mdx
│   │       ├── usage/
│   │       │   ├── cli.mdx
│   │       │   ├── tui.mdx
│   │       │   ├── web.mdx
│   │       │   ├── desktop.mdx
│   │       │   ├── sessions.mdx
│   │       │   ├── providers-models.mdx
│   │       │   ├── tools-permissions.mdx
│   │       │   ├── agent-teams.mdx
│   │       │   ├── mcp.mdx
│   │       │   └── semantic-engine.mdx
│   │       ├── operations/
│   │       │   ├── install-linux.mdx
│   │       │   ├── install-windows.mdx
│   │       │   ├── headless-server.mdx
│   │       │   ├── lan-tailscale.mdx
│   │       │   ├── autostart.mdx
│   │       │   ├── backup.mdx
│   │       │   ├── upgrade-rollback.mdx
│   │       │   └── security.mdx
│   │       ├── reference/
│   │       │   ├── configuration.mdx
│   │       │   ├── keybinds.mdx
│   │       │   ├── environment.mdx
│   │       │   ├── build-markers.mdx
│   │       │   └── independent-maintenance.mdx
│   │       └── troubleshooting.mdx
│   └── styles/
└── public/
```

首版侧边栏建议：

1. 开始使用：环境准备、源码构建、首次启动、基础配置
2. 构建与打包：构建总览、`build:local`、backend/frontend/desk 拆分、独立 server、desktop、语义引擎
3. 使用手册：CLI、TUI、Web GUI、Desktop、会话、Provider/Model、工具与权限、Agent Teams、MCP、语义引擎
4. 运维：Linux/Windows 安装、无头 server、LAN/Tailscale、开机自启、备份、升级回滚、安全
5. 参考：配置、快捷键、环境变量、构建标记、独立维护
6. 故障排查

## 4. 内容来源映射

- 构建与打包：根 `README.md` 的“快速开始（源码运行）”、`package.json` scripts、`script/build-*.ts`、`BUILD.md`、`specs/build-markers.md`。
- 独立维护与更新：`specs/independent-maintenance.md`、`README.md`。
- Agent Teams：`specs/agent-teams*.md`、`README.md` 对应章节。
- LAN / Tailscale / laptop bridge：`specs/lan-access.md`、`specs/laptop-bridge.md`。
- 语义引擎：`semantic-server/README.md`、`LLM-IDE-SPEC/`。
- 通用使用说明：`packages/web/src/content/docs` 作为素材，但必须改写安装、版本、部署和本地构建相关内容。
- 配置项：`packages/opencode/script/schema.ts` 产物或现有 config 文档；后续应自动生成配置参考，避免手写漂移。

## 5. MVP 顺序

1. 搭 `packages/docs` 骨架：Starlight、静态输出、中文侧边栏、首页。
2. 写“能跑起来”的路径：环境准备 → 源码构建 → 首次启动 → 选择 provider/model。
3. 写构建矩阵：`build:local`、`build:backend/frontend/desk`、`build:server`、`deploy:headless`、desktop 安装包。
4. 写日常使用：CLI、Web、Desktop、会话、工具权限。
5. 写本仓库特色：Agent Teams、MCP、语义引擎、LAN/Tailscale。
6. 写运维与排障：安装、无头、自启、备份、升级、安全。
7. 最后补参考页和英文翻译。

## 6. 待定

- `packages/docs` 的 base 路径用 `/docs`、`/manual` 还是根路径。
- 首版是否只做中文，还是中英双栏同步。
- 静态站点独立部署，还是后续由 OpenCode server 在 `/docs` 提供。
- 是否复用 `packages/web` 的主题组件，还是使用 Starlight 默认主题。
- 配置参考是否从 schema 自动生成，以及生成脚本放在哪个包。
