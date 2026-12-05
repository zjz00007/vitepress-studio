# VitePress Studio

[![npm version](https://img.shields.io/npm/v/vitepress-studio.svg)](https://www.npmjs.com/package/vitepress-studio)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

面向 VitePress 的本地可视化管理后台：配置、导航、侧边栏、内容、首页、媒体、构建与部署，全部在一个浏览器界面里完成。

VitePress Studio 以 **CLI + 本地服务** 的形式运行，不接管你的项目运行时。所有修改仍然落在原生 VitePress 文件系统里，随时可以停用工具、回到手写配置。

## 特性

- **一条命令启动**：在项目根目录（或任意空目录）执行 `npx -y vitepress-studio`，浏览器自动打开后台；空目录会进入初始化向导，用官方命令帮你创建 VitePress 项目。
- **托管模式 · 零文件修改**：默认接入方式只生成一个 Studio 管理的包装配置文件（`.vitepress/config/index.*`），利用 VitePress 的配置解析优先级合并可视化配置——不改动你的任何文件，删除该文件即完全脱离工具。
- **可视化配置**：站点信息、导航、侧边栏、首页 Hero / Features、社交链接、页脚、搜索等。
- **变更预览硬绑定**：写入 `studio.config.json` 前必须确认 diff，不会静默覆盖。
- **乐观锁**：配置、Markdown、栏目页发布都带 hash 校验，外部修改会触发冲突提示。
- **自动备份**：写入前备份到 `.vitepress/.studio/backup/`，保留最近 20 次，可在后台一键回滚。
- **侧边栏只增不删**：自动生成只追加新条目，不删除、不重排已有条目。
- **内容管理**：文章列表、新建、重命名 / 移动、删除、发布到栏目。
- **Markdown 编辑**：Vditor 所见即所得 + 按需加载的 CodeMirror 源码模式，支持粘贴上传图片。
- **媒体库**：上传、画廊预览、删除前备份。
- **构建与预览**：启动本地 VitePress dev server、生产构建、日志、产物统计、zip 打包。
- **部署配置**：生成 GitHub Pages / Vercel / Netlify 配置模板。
- **项目诊断**：失效链接、缺失 title / description、Frontmatter 解析问题，可修复项一键补全。
- **本地安全边界**：Fastify 仅绑定 `127.0.0.1`，并校验 Host / Origin；写入路径拒绝目录穿越。

## 环境要求

- Node.js >= 20
- 一个已经安装好 `vitepress` 的 VitePress 项目
- 支持 Windows / macOS / Linux

## 快速开始

### 已有 VitePress 项目

在项目根目录执行：

```bash
npx -y vitepress-studio
```

浏览器会自动打开 `http://127.0.0.1:4839`。首次保存配置时按提示启用**托管模式**——Studio 只生成一个自己管理的包装配置文件，不修改你的任何文件，之后所有可视化配置只写入 `.vitepress/studio.config.json`。

如果你的项目已有 `.vitepress/config/index.*`（包装位被占用），可退回到注入模式：`config.mts` 被一次性注入两行合并入口。

### 还没有 VitePress 项目？

在任意目录执行同一条命令，后台会进入**初始化向导**：

1. 检查 Node.js 与包管理器环境
2. 填写站点名称、目录等基本信息
3. 确认并执行官方命令搭建项目（`npm add -D vitepress` + `npx vitepress init`，日志全程可见；若官方脚手架的交互提示无法自动应答，会按 vitepress 包内官方模板完成搭建，产物一致）
4. 自动识别新项目，进入后台开始像 CMS 一样管理

### 注入模式（可选）

偏好手写配置合并入口的用户，也可手动在 `.vitepress/config.mts` 加入：

```ts
import studioConfig from './studio.config.json'

export default defineConfig({
  ...studioConfig
  // 你的原有配置
})
```

之后所有可视化配置只写入 `.vitepress/studio.config.json`，不会反复改写你的 `config.mts`；删除这两行即可完全脱离工具。

## CLI

```bash
vp-studio [options]

  -p, --port <n>   服务端口（默认 4839）
  --no-open        不自动打开浏览器
  --cwd <dir>      项目根目录（默认当前目录）
  -h, --help       显示帮助
```

## 本地开发

```bash
npm install
npm run build

# 以 demo-docs 为测试项目启动
node bin/vp-studio.mjs --cwd ../demo-docs --no-open --port 4839
```

常用脚本：

```bash
npm run dev:client   # Vite dev server，端口 5188，/api 代理到 4839
npm run dev:server   # tsx watch 启动服务端
npm run build        # 构建前端 + 服务端到 dist/
npm run start        # 运行已构建的 CLI
```

## 数据与安全

- 配置、Markdown、图片等仍然保存在你的项目里，不使用数据库。
- 备份目录：`<vitepressDir>/.studio/backup/`。
- 服务只监听 `127.0.0.1`，不对外网或局域网开放。
- 写入接口只允许操作文档目录内的普通内容路径，拒绝 `.vitepress`、`.studio`、`.git`、`node_modules` 等受保护目录。
- 删除、重命名、诊断修复、栏目发布等写入路径都会先备份。
- 本项目定位为本地单用户工具，不提供账号体系或多用户并发协作。

更完整的架构与维护说明见 [ARCHITECTURE.md](./ARCHITECTURE.md)。

## 已知限制

- 单项目模式：一次只管理通过 `--cwd` 指定的一个 VitePress 项目。
- 预览和构建依赖项目本地已安装的 VitePress；找不到本地依赖时会回退到 `npx vitepress`。
- 托管模式下 `.vitepress/config/` 目录由工具生成与维护，请勿在其中手动放置文件（放置后工具会识别为占用并回退注入模式）。
- 栏目页文章列表区块之外的 Markdown 内容不会被工具改写。
- 侧边栏自动生成不会自动删除失效条目，交由诊断工具提示用户手动处理。

## License

[MIT](./LICENSE)
