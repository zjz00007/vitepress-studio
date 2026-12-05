# VitePress Studio 架构与开发指南

> 本文档面向后续维护者（包括 AI 助手），读完即可上手添加 / 修改功能。
> 配套规划文档：`../VitePress可视化配置管理系统规划方案.md`

## 一、项目是什么

**VitePress Studio** = 轻量 CLI 工具 + 本地浏览器后台，用于可视化管理 VitePress 站点（配置、导航、侧边栏、内容、首页、构建、部署）。

核心设计理念（改动时不可违背）：

1. **文件系统即数据库**：不引入任何运行时依赖，所有操作直接读写原生 VitePress 项目文件。
2. **零侵入（托管优先）**：默认接入方式为「托管模式」——Studio 在 `.vitepress/config/index.<ext>` 生成一个包装配置，利用 VitePress 优先解析 `config/index.*` 于 `config.*` 的规则遮蔽用户配置，**不修改用户任何文件**；删除该包装文件即完全脱离。仅当用户已自建 `config/index.*`（遮蔽位被占）时降级为「注入模式」：`config.mts` 只被一次性注入两行（import + `...studioConfig` 展开合并）。两种模式下所有可视化配置都只写入 `.vitepress/studio.config.json`。
3. **变更预览硬绑定**：所有配置写入（studio.config.json）必须先走 diff 预览确认，用户确认才落盘。这不是可选项。
4. **侧边栏「只增不删」**：自动生成只追加尚不存在的条目，从不删除/重排已有条目；文件本身是唯一真相源。
5. **本地安全边界**：Fastify 只绑定 `127.0.0.1`；Host 校验（防 DNS rebinding）+ Origin 白名单（best-effort，非浏览器客户端无 Origin 放行）。
6. **备份优先**：所有写入路径前自动备份到 `.vitepress/.studio/backup/`，保留最近 20 次，可回滚。

## 二、运行与构建命令

```powershell
cd vitepress-studio
npm run build          # = build:client (vite) + build:server (tsc)
npm run build:client   # 产物 → dist/client
npm run build:server   # 产物 → dist/server
npm run start          # node bin/vp-studio.mjs
npm run dev:client     # Vite dev server（端口 5188，/api 代理到 4839）
npm run dev:server     # tsx watch
npm test               # 纯函数单测：lib/headSlots.ts + scripts/adopt.test.ts（无 Vue 依赖）
npx tsc -p tsconfig.json --noEmit   # 前端类型检查（.vue 不在检查范围内）

# 对 demo 项目启动（必须 build 后运行）
node bin/vp-studio.mjs --cwd ..\demo-docs --no-open --port 4839
# 后台地址 http://127.0.0.1:4839
```

**测试项目**：`../demo-docs/` 是一个标准 VitePress 项目（vitepress 1.6.x），所有端到端验证都拿它当靶子。改完代码必须先 `npm run build`（服务端跑的是 dist 产物，不是 src！tsx 才跑 src）。

**技术栈**：Vue 3 + Vite 7 + Naive UI + vuedraggable + CodeMirror 6（前端）；Fastify 5 + @fastify/static + chokidar + gray-matter（服务端）；TypeScript 严格模式。

## 三、目录结构

```
vitepress-studio/
├── bin/vp-studio.mjs              # npm bin 入口，仅 import dist 产物
├── vite.config.client.ts          # Vite 配置（注意：构建/开发都要 --config 指定它）
├── tsconfig.json                  # 前端 TS（noEmit，仅编辑器/vite 用）
├── tsconfig.server.json           # 服务端 TS（NodeNext，输出 dist）
├── dist/                          # 构建产物（client + server）
└── src/
    ├── shared/types.ts            # ★ 所有 API 类型。前后端共享，加字段必改这里
    ├── server/
    │   ├── cli/index.ts           # CLI 入口：参数解析、项目校验、启动服务、开浏览器
    │   ├── index.ts               # ★ Fastify 服务：安全钩子 + 全部 REST 路由（按 Phase 分组注释）
    │   ├── project.ts             # 项目识别（vitepressDir/config 版本/包管理器/injected 检测）
    │   ├── files.ts               # FileManager：目录树/读写/增删移动 + 移动时链接修正 + 路径防穿越/写入保护
    │   ├── pathUtils.ts           # 路径包含判断（srcDir / 项目根边界复用）
    │   ├── content.ts             # ContentManager：markdown 读写（gray-matter）+ 图片上传 + 文章列表增量缓存（PostIndex）
    │   ├── studioConfig.ts        # studio.config.json 读写 + sha1 hash（乐观锁用）
    │   ├── diff.ts                # 纯对象深度 diff（点分隔路径 [i] 数组），diff 预览的数据源
    │   ├── inject.ts              # config.mts 入口注入（三种保守形态，复杂写法拒绝并给手动指引）+ stripInjectedContent 还原
    │   ├── adopt.ts               # ★ 遮蔽字段接管：mini JS scanner 剥离被遮蔽的顶层字面量键 + import() 读取键值（JSON 导入属性重试）
    │   ├── shell.ts               # 安全子进程封装：needsShell/quoteForShell/toShellCommand/spawnSafe（Windows .cmd + 参数转义）
│   ├── managed.ts             # ★ 托管模式：生成/检测/删除 .vitepress/config/index.<ext> 包装配置（遮蔽用户配置，零文件修改）
│   ├── setup.ts               # ★ SetupRunner：初始化向导（环境自检 → 官方 npm add -D vitepress → npx vitepress init，stdin 应答失败时降级复制官方 template 目录）
    │   ├── backup.ts              # BackupManager：时间戳备份/列表/回滚，支持目录与多文件唯一存储，保留 20 次
    │   ├── autosidebar.ts         # 侧边栏生成 + mergeAddOnly（只增不删核心算法）
    │   ├── links.ts               # 失效链接扫描（nav + sidebar）
    │   ├── diagnostics.ts         # 项目诊断（SEO/标题/前置 frontmatter）+ 一键修复
    │   ├── preview.ts             # PreviewScheduler：vitepress dev 子进程（iframe 预览用）
    │   ├── build.ts               # BuildScheduler：vitepress build 子进程 + 产物统计 + 退出清理
    │   ├── zip.ts                 # 纯 Node 跨平台目录打包（CRC32 + deflate，无 PowerShell 依赖）
    │   ├── deploy.ts              # 部署配置生成（gh-pages workflow / vercel.json / netlify.toml）
    │   └── sync.ts                # SyncWatcher：chokidar 监听 + SSE 推送（/api/events）
    └── client/
        ├── index.html
        └── src/
            ├── main.ts            # createApp + 引入全局布局样式 styles/admin.css
            ├── styles/admin.css   # ★ 全局设计系统（复用自 vitepress-studio-admin.html 原型）：token + 外壳布局 + page-head/card/grid/form-item/list-card/stat/summary/two-pane/editor/logbox/progress/code 等布局类（表格样式限定在 .list-card 内，不污染 NDataTable）
            ├── App.vue            # ★ 布局壳（自写 CSS，对齐原型）：顶栏（品牌+站点名入口+连接状态+预览站点）+ 分组侧栏（概览/内容/站点/发布，右缘圆形折叠按钮）+ 主区 page-head + 保存流程编排（diff 预览 / 注入 / 冲突）
            ├── store.ts           # ★ 全局 reactive state（config/project/pages/files/activeMenu）+ SSE 订阅
            ├── api.ts             # ★ fetch 封装（ApiError 带 status），全部端点定义
            ├── lib/               # 纯函数工具库（无 Vue 依赖，可单独跑测试）
            │   ├── nav.ts             # 导航/侧边栏链接反查标题、__uid 生成
            │   ├── columns.ts         # 栏目判定（目录含 md 即文章栏目）
            │   └── headSlots.ts       # ★ head 标签语义槽位模型：归属判定 / 分区 / 写回 / 冲突检测 / 脚本文本往返（serializeScripts↔parseScriptSnippets）/ 跟踪 ID 识别与同步替换 / 分享地址改写 / base 与绝对地址换算
            ├── views/             # 每个菜单项一个视图组件
            │   ├── ProjectView.vue      # 项目概览仪表盘（项目信息 + 快捷入口卡片，可 navigate 跳转；「接入方式」三态卡片：托管/注入/未接入，支持立即接入、切换到托管、退出托管）
            │   ├── SetupWizardView.vue  # ★ 初始化向导（全屏，setupRequired 时替代管理外壳）：环境检查 → 项目信息表单 → 官方命令确认 → 实时日志执行 → recheck 进后台
            │   ├── SiteConfigView.vue   # 全局站点配置表单（顶部 sticky 分组锚点导航 + .card 分区；站点网址属基础信息、不藏在分享卡片里；关键词在基础信息卡、写入 head 的 meta keywords（headSlots keywords 槽位）；Logo 走图片库选择/上传；默认语言三选一，内置文案由系统自动写入 themeConfig，不暴露文案字段）
            │   ├── NavStructureView.vue # 导航结构（顶部导航/侧边栏双 Tab，v-show 保持子视图挂载；Tab 内复用 NavEditorView 与 SidebarEditorView）
            │   ├── NavEditorView.vue    # 导航栏编辑（原型 nav-item 卡片风：拖拽 + 下拉分组 + 页面选择器）
            │   ├── SidebarEditorView.vue# 侧边栏编辑（原型 two-pane 双栏：左栏目列表 + 右编辑区 nav-item 卡片；发布流自动收录，扫描收录兜底；「其他/未关联」归集）
            │   ├── ColumnView.vue       # 栏目管理（原型 list-card 表格 + 新建栏目 NModal；中文名行内编辑）
            │   ├── ContentView.vue      # 内容管理（CMS 文章列表：搜索/目录筛选/新增/重命名/删除；点文章跳独立编辑页）
            │   ├── PostEditorView.vue   # 独立文章编辑页（原型 crumb + editor-bar/editor-area 卡片化容器；返回列表带脏数据确认；发布流在此）
            │   ├── HomeConfigView.vue   # 首页 home layout 表单/源码双模式（原型 page-tabs + form-item/grid 布局 + features nav-item 卡片；源码模式整文件读写，含 frontmatter）
            │   ├── MediaView.vue        # 媒体资源页（图片库整页版：分类筛选/搜索/拖拽或点击上传/复制引用路径，逻辑与 ImageManagerModal 同源）
            │   ├── BuildView.vue        # 构建发布（原型 stat 统计卡 + 进度/产物构成 progress + logbox 日志；部署相关已拆出）
            │   ├── DeployView.vue       # 部署配置（原型平台 entry 选择卡 + code 预览确认写入：gh-pages workflow / vercel.json / netlify.toml + FTP 发布指引）
            │   ├── BackupView.vue       # 备份管理（原型 stat 卡 + list-card 表格 + 回滚二次确认）
            │   └── DiagnosticsView.vue  # 项目诊断（原型 summary-card 汇总 + list-card 表格 + 一键修复）
            └── components/
                ├── DiffPreviewModal.vue# 变更预览弹窗（保存流程必经，含冲突处理与注入确认）
                ├── ConfigSaveBar.vue   # 表单页底部的放弃/保存按钮（复用 App.vue 注册的保存流程，替代全局浮动保存栏）
                ├── HeadEditor.vue      # 页面头部（Head）编辑：NForm 左标签布局（与其它表单一致），按「目的」分行——站点图标 / 分享图片（均为图片库选图或上传的单图块，不露路径输入框）/ 统计脚本 textarea；分享标题·描述·内容类型·卡片样式不单独配置（各平台抓不到 og:* 会回退到 <title> 与 meta description）；未归类的标签原样保留但不再提供编辑入口（页面只给提示条），落盘仍是 HeadConfig[]
                ├── PageSelectorModal.vue# 链接选择器（「站内页面」左栏目右文件双栏 +「自定义网址」Tab；栏目取自 /api/columns 与栏目管理同源；搜索时全站匹配，双击即选；emit 最终完整链接：站内 /xxx，外链原样，父视图直接写入不再补前缀）
                ├── CreatePostModal.vue  # 新增文章表单（标题/所属栏目/描述；文件名双模式：自动生成 ID 或自定义 ASCII 名称，禁中文）
                ├── ImageManagerModal.vue# 图片库弹窗（上传/画廊/插入），Markdown 编辑器与 Logo 共用；整页版见 MediaView
                ├── MarkdownEditor.vue  # Vditor 编辑器封装（编辑/沉浸）+ 图片粘贴上传 + insertAtCursor；纯源码模式按需加载 SourceEditor（CodeMirror 6）
                └── FrontmatterPanel.vue# 页面属性表单 + 自定义字段 + SEO 预览卡片
```

## 四、核心数据流

### 4.1 配置保存流（最重要的流程，别破坏它）

```
视图组件直接改 store.config（reactive）→ markDirty() → 各表单页底部的 `<ConfigSaveBar>`（放弃 / 保存）出现
→ 用户点「保存」→ App.vue 注册的 saveHandler → POST /api/config/preview（传 cleanConfig(studio.config) + baseHash）
→ 返回 diff 数组 → DiffPreviewModal 展示（若未接入：canManage 时展示托管包装预览（默认展开，可「仅保存」），不可托管时回退展示注入预览）
→ 用户确认 → POST /api/config/apply（服务端：备份 → 写 studio.config.json；托管模式下忽略 inject 参数）
→ 若选了「启用托管」再调 POST /api/managed/enable（可带 revertContent 同步还原 config.mts 注入）
→ 重新 GET /api/config 刷新 baseHash → onSaved() → refreshProject() 同步接入状态
```

- 接入模式由文件系统实时推导（`deriveAttachMode`：托管包装 > config 注入 > 未接入），不存 settings.json——包装文件被手动删除即自动回到未接入态。
- `cleanConfig()`（store.ts）：深拷贝并剥离 `__` 开头的内部字段（如拖拽用的 `__uid`），**落盘 JSON 必须干净**。
- `baseHash`（sha1）乐观锁：磁盘 hash 与客户端不符 → 409 → 前端弹「覆盖 / 重新加载」。
- 导入配置也走这条流：导入只设置 store.config + markDirty，由用户手动保存确认。

### 4.2 Markdown 保存流（独立于配置保存）

```
ContentView 打开文件 → GET /api/markdown?path=xxx（返回 body/frontmatter/hash）
→ 编辑 → POST /api/markdown/save（带 baseHash，服务端先备份再写）→ 409 时前端给「覆盖/重载」选项
```

每个文件独立乐观锁，与全局配置的 baseHash 互不干扰。

- 入口先做显式参数校验：缺 `relPath`、缺 `body`/`frontmatter`、把参数名写成 `content` → **400**（不再静默按原内容重写）；文件不存在 → **404**。
- **`baseHash` 默认强制**（`/api/markdown/save` 与 `/api/files/write` 同规则）：不传 → 400，传了但过期 → 409；确实要无锁覆盖时显式传 `force: true`。
- 读写两侧统一 `stripBom()`，避免「内容没变但 hash 变了」。

### 4.2.1 文章列表缓存（大规模文章目录）

`/api/posts` 不走「每次请求全量扫描」：`ContentManager.listPosts()` 首次调用时扫描全站 md 建内存索引，之后只重读变动文件。FileSystem 仍是唯一真相源，内存索引只是读缓存。

- 增量来源两条：**SyncWatcher 的 chokidar 回调**（`sync.ts` 的 `onFileEvent`，不等 SSE 的 500ms 防抖）+ **本地写路径同步标记**（markdown/save、files/write|create|rename|delete、posts/create、backup/restore 内部直接调 `markPostPathChanged`），保证写完立刻再查列表不会读到旧值。
- 目录级变动（`addDir`/`unlinkDir`）直接失效缓存；另有 5 分钟 TTL 兜底全量重建，防监听遗漏。
- `buildPost()` 一次读取同时取 title/draft/description/mtime（旧实现标题调 `extractTitle()` 会二次读文件+解析，已合并）。
- 前端 `ContentView.vue` 的客户端分页（每页 20 条）保留，DOM 只渲染当前页。

### 4.3 双向同步（SSE）

```
服务端 SyncWatcher(chokidar) 监听 srcDir + studio.config.json
→ 变更聚合 500ms → SSE /api/events 推 {type: 'file-changed' | 'config-changed'}
→ 客户端 onSyncEvent 订阅：ContentView 刷新文章列表；检测当前文件外部修改（dirty 时提示冲突）
```

### 4.4 子进程调度（preview / build）

`preview.ts` 与 `build.ts` 结构相同：
- 优先 `createRequire(root/package.json).resolve('vitepress/package.json')` 定位本地 bin，用 `process.execPath` 直调（无 shell 开销）
- 失败回退 `npx.cmd`——`.cmd` 入口必须 `shell:true`，但**参数必须先转义**：统一走 `shell.ts` 的 `spawnSafe()`，不再手写 `shell:false + npx.cmd`（Windows 下会同步抛 `EINVAL`）
- **合并捕获 stdout + stderr**（VitePress 正常输出写 stderr），**成败只看退出码**，绝不解析输出关键词
- Windows 杀进程树用 `taskkill /pid <pid> /T /F`（dev 服务必须，否则留孤儿进程）

`setup.ts` 的向导子进程同样走 `spawnSafe()`，`siteDir` 另有白名单正则 `/^[A-Za-z0-9][A-Za-z0-9._/-]*$/`，避免拼接 shell 触发 `DEP0190`。

### 4.5 遮蔽字段接管（shadow takeover）

**问题**：`...studioConfig` 展开在前、手写字面量在后时，用户配置整体胜出——Studio 里改站点标题站点却不变，而 UI 只有黄色警告没有处理入口。

**流程**（`src/server/adopt.ts` + `index.ts` 的 `/api/shadow/*`）：

```
GET /api/project 实时重扫 → info.shadowedKeys（不在 detect.shadowedKeys 上）
→ 前端警告条点「接管」→ POST /api/shadow/preview
   服务端先 ctx.detect = detectProject(opts.root)（配置可能在启动后才被外部改）
   ① findConfigObject 定位目标对象（export default / module.exports 后第一个 `{`，否则最后一个顶层对象）
   ② mini JS scanner（tokenize + 括号深度）剥离目标对象内的顶层字面量键，
      只接管 STUDIO_CONFIG_KEYS ∩ STUDIO_MANAGED_KEYS（locales 等不在内）
   ③ import() 带 cache-bust 读取键值，算出 proposed（Studio 侧已有现成值则保留，只补空缺）
   ④ 返回 { keys, adopted, manual, diff, valueChanges, after, configHash }
→ Modal 展示 diff + 黄条提示「接管后生效值会变」→ POST /api/shadow/apply
   校验 configHash（409）→ 重算 after 与前端提交的逐字一致（否则 400）
   → 备份 config.mts + studio.config.json（双文件唯一存储）→ 双写 → 重扫
```

**关键实现约束**：

- **删除范围按「整段」决定换行**：相邻属性（间隔只有空白）先合并成一个 run，再统一决定是否吃前/后换行——两段各吃同一条换行会范围重叠，删出语法错误。
- **属性前是行注释时必须保留那个换行**：否则 `})` 会挤进注释行，整个配置变成语法错误。
- 删除后必须 `isBalanced()`（括号深度归零、字符串闭合），不通过就原样返回、绝不写盘。
- 值不可 JSON 序列化的键（函数等，`isJsonSafe`）不删除，报为 `manual` 交用户手工处理。
- 定位不到目标对象 / 源码括号不闭合 → 原样返回 `removed: []`。
- `config.mts` 若 `import './x.json'`，Node 会抛 `ERR_IMPORT_ATTRIBUTE_MISSING` → `importDefault()` 失败后用同目录临时副本加 `with { type: 'json' }` 重试，读完即删。

单测：`scripts/adopt.test.ts`（23 项，`npm test` 一起跑）。

## 五、REST API 一览（全部定义在 server/index.ts，按注释分组）

| 分组 | 端点 | 说明 |
| --- | --- | --- |
| 项目 | GET /api/project | 项目信息 + injected/managed/canManage/attachMode 状态；未识别到项目时返回 setupRequired: true |
| 配置 | GET /api/config · POST preview · POST apply · GET export | baseHash 乐观锁贯穿；apply 响应含 mode；托管模式下 apply 忽略 inject 参数 |
| 托管 | GET /api/managed/preview | 返回 canManage + 包装文件完整内容 + 目标路径 + 需还原的 config.mts 内容（revertContent） |
| 托管 | POST /api/managed/enable | 生成包装配置；revertContent 与服务端剥离结果比对一致才写（防错写，写前备份） |
| 托管 | POST /api/managed/disable | 删除包装配置（先备份），config/ 目录清空后一并删除 |
| 注入 | GET /api/inject/preview | 返回注入后完整 config.mts 内容 |
| 注入 | — | 前端把 `injectedContent` 随 apply 提交，服务端校验含合并入口才写 |
| 遮蔽接管 | POST /api/shadow/preview · apply | 把 `config.mts` 里遮蔽 Studio 的字面量键接管进 `studio.config.json`；preview 返回 diff/valueChanges/after/configHash，apply 校验 configHash 与 after 逐字一致，双文件备份后双写（详见 4.5） |
| 向导 | GET /api/setup/env | Node 版本 / 包管理器 / package.json / vitepress 检测 |
| 向导 | POST /api/setup/start · GET status | SetupRunner 执行官方命令序列（日志内存缓冲，2s 轮询）；仅未初始化时可用 |
| 向导 | POST /api/setup/recheck | 重跑 detectProject，成功后原地重建 ServerContext（停旧子进程/监听，管理器换新，SyncWatcher 实例复用保 SSE） |
| 文件 | GET /api/files · POST create/rename/delete/write | write 为整文件写（源码模式），强制 `baseHash`（`force: true` 豁免）；读取经 FileManager.resolve 防穿越，写入经 resolveWritable 额外拒绝 .vitepress/.studio/.git/node_modules |
| Markdown | GET /api/markdown · POST /api/markdown/save | gray-matter 序列化保留正文；GET 额外返回 `content`（完整原文含 frontmatter，供源码模式）；save 强制 `body`/`frontmatter` 参数名与 `baseHash`（`force: true` 才豁免） |
| 文章 | GET /api/posts · POST /api/posts/create | CMS 文章列表（排除 index.md，mtime 倒序）；创建文章（slug 缺省自动生成 post-YYYYMMDD-xxxxxx） |
| 上传 | POST /api/upload | base64 → public/images/，重名加时间戳 |
| 图片管理 | GET /api/images · GET /api/images/raw · POST /api/images/delete | 画廊列表/缩略图（限制 public/ 内）/删除（删除前备份，路径校验复用 lookupImage） |
| 页面 | GET /api/pages | 文件树（含标题提取）供页面选择器 |
| 侧边栏 | POST /api/sidebar/generate | 返回 mergedItems，前端写入待保存配置走 diff 流 |
| 链接 | POST /api/links/scan | nav+sidebar 失效链接 |
| 诊断 | POST /api/diagnostics/scan · fix | fix 只补 title（按 h1→文件名），文件限制在 srcDir 内且写入前备份 |
| 预览 | POST start/stop · GET status | dev 服务子进程 |
| 构建 | POST start/zip · GET status | 统计含 byExt 占比；zip 使用纯 Node 跨平台打包 |
| 部署 | GET/POST deploy/preview · POST apply | preview 返回文件内容供确认（GET 与 POST 共用 `deployPreview`） |
| 备份 | GET /api/backup/list · POST restore | |
| SSE | GET /api/events | text/event-stream |

## 六、如何添加新功能（标准步骤）

以「给全局配置加一个新字段」或「加一个新页面」为例：

1. **shared/types.ts**：加 API 请求/响应类型（前后端唯一类型源）。
2. **服务端**：如需新模块，在 `src/server/` 建文件（class 或纯函数），然后在 `index.ts` 顶部 import、按需挂到 ServerContext、在路由区按 `// ---- 分组名 ----` 注释风格添加路由。校验请求 body（白名单字段），错误用 `reply.code(400).send({ error: message })`。
3. **api.ts**：加方法。**POST 必须带 `body: JSON.stringify({...})`**，哪怕空对象——见「坑」第 1 条。
4. **视图组件**：`src/client/src/views/` 新建 `XxxView.vue`，组件里从 store 取状态；用户可直接改 `studio.config`（配置类）或调独立 API（文件类）。
5. **App.vue**：外壳为自写 CSS（对齐 `vitepress-studio-admin.html` 原型，全局类在 `styles/admin.css`）。menuGroups 按「概览/内容/站点/发布」分组（原型信息架构：导航+侧栏合并为「导航结构」；首页配置归入「站点」组；部署/备份/诊断为独立菜单；媒体资源为独立页），viewMap/viewMeta 注册视图（`post-editor` 不在菜单）。顶部「预览站点」按钮：启动 dev 服务并轮询就绪后 `window.open` 新标签页，端口固定 5174。不做全局浮动保存栏：所有会改 `studio.config` 的页面（站点配置 / 导航结构 / 栏目管理，以及发布流程产生待保存侧栏配置的内容页/编辑页）在表单底部放 `<ConfigSaveBar>`，通过 store 的 `registerConfigActions` 复用 App.vue 的保存流程。若视图用了 `useMessage` 类能力，用 `createDiscreteApi`。视图内跳转用 store 的 `navigate(key)`（activeMenu 已入 store）。
6. **验证**：`npm run build` → `node bin/vp-studio.mjs --cwd ..\demo-docs --no-open` → curl 冒烟 → 浏览器过一遍交互。

修改现有视图时的约定：
- 表单字段直接改 `studio.config` / `themeConfig()` 并调 `markDirty()`；不要自己写 fetch+save。
- 所有「删除/覆盖」类操作必须二次确认（dialog.warning）。
- UI 库是 Naive UI，按需显式 import（main.ts 不再全量注册），避免把未使用的组件打进首屏包。

## 七、踩过的坑（重要！）

1. **空 body 的 POST**：浏览器 fetch 带 `Content-Type: application/json` 但无 body 时，Fastify JSON 解析报 400 Bad Request。所有 POST 都要 `body: JSON.stringify({})`。（curl 不带 Content-Type 反而没问题，别被 curl 测试骗了）
2. **naive-ui Provider 上下文**：`useMessage()/useDialog()` 不能在渲染 Provider 的同一个组件（App.vue）里调用。本项目统一用 `createDiscreteApi(['message', 'dialog'])`，新组件也照此办理。
3. **NTree 没有 `select` 事件**：要用 `update:selected-keys`。NLayoutSider 等组件别忘了 import。
4. **v-model 不能绑定复杂表达式**：`v-model:value="(x as string) ?? ''"` 会编译失败，改 `:value` + `@update:value`。
5. **Vite 配置文件名**：vite.config.client.ts 不是默认名，命令必须 `vite --config vite.config.client.ts`（scripts 里已配置）。
6. **`__uid` 污染**：vuedraggable 需要 item-key，条目上加了 `__uid`。任何要落盘的 config 必须经 `cleanConfig()` 剥离 `__` 前缀字段。
7. **Windows spawn**：`.cmd` 文件必须 `shell: true`（Node ≥18 否则 EINVAL），但带空格的可执行路径又不能配 shell:true（见第 18 条）——统一走 `src/server/shell.ts` 的 `spawnSafe()`，由它判断是否需要 shell 并转义参数，别再手写。杀子进程树用 taskkill。
8. **tsx watch vs dist**：`dev:server` 跑 src，`start` 跑 dist——改完服务端不 build 直接 start 会以为「没生效」。
9. **VitePress dev 预览端口**：固定 5174（默认 5173 容易和用户自己的 dev server 冲突）。
10. **demo-docs 的 .vitepress/cache 临时文件**：VitePress dev/build 会产生 `config.mts.timestamp-*.mjs` 等临时文件，测试后清理无妨，不是 bug。
11. **`lang` 不会翻译默认主题文案**：`lang: 'zh-CN'` 只设置 `<html lang>`，VitePress 默认主题的「上一页 / On this page / Return to top / Search」等是组件内硬编码英文兜底，必须在 `themeConfig` 显式写 `outline.label`、`docFooter.prev/next`、`lastUpdatedText`、`returnToTopLabel`、`sidebarMenuLabel`、`editLink.text`，本地搜索还要写 `search.options.locales.root.translations`（单语言站点 localeIndex 固定为 `root`，不是 `zh-CN`），404 页面是 `notFound.title/quote/linkLabel/linkText`。SiteConfigView 把语言收敛为简体中文/繁体中文/英文三项，内置文案按语言写入 themeConfig（切换语言整体替换，进入页面时只补空白项），用户无需手动填写文案字段。
12. **栏目中文名的显示来源**：新建 / 行内改名只把 `label` 写进 `store.config`（待保存），`/api/columns` 读的是磁盘 `studio.config.json`，返回的 `label` 仍是 `null`。`ColumnView` 必须用 `studio.config.columns` 叠加待保存映射；行内草稿也不能在读取时缓存空串，否则保存后输入框仍显示空名称。新建栏目的目录名已改为必填（小写字母 / 数字 / 连字符，前后端双重校验），不再自动生成 `column-YYYYMMDD-*` 目录。
13. **`vite build` 不做类型检查**：esbuild 直接剥掉类型，`import type` 从不存在的路径也能构建通过（历史上 `src/client/src/*.ts` 里的 `shared/types` 多写了一层 `../` 就这样活了下来）。改完前端必须另跑 `npx tsc -p tsconfig.json --noEmit`；`.vue` 文件 `tsc` 根本不解析，只能靠 `vite build` + 浏览器过一遍。`src/client/env.d.ts` 的 `*.vue` 模块声明不能删，删了 `main.ts` 的 `import App from './App.vue'` 就报错。
14. **客户端相对路径按文件所在目录算**：`src/client/src/*.ts` 引 `shared/types` 是 `../../shared/types`，而 `src/client/src/{components,views,lib}/*` 是 `../../../shared/types`。同名 import 差一层是正常的，别「统一」成一个写法。
15. **NForm `label-width` 是 border-box**：naive-ui 的 label 元素把 `padding: 0 12px 0 0` 含在 label-width 里，控件实际从 label-width 边界开始。在 NForm 之外自定义「左标签 + 右控件」行时，必须用 `box-sizing: border-box; width: 同 label-width; padding-right: 12px`（参考 SiteConfigView 的 `.search-provider-label`），不能用 `gap: 12px`，否则控件比 NForm 行偏右 12px。全页各卡 label-width 统一 110px。
16. **vitepress 没有 `--config` 选项**（1.6.x CLI 全文 minimist 透传，无该参数）：托管模式靠的是配置解析优先级 `config/index.js > config.js > config/index.ts > config.ts > config/index.mjs > config.mjs > config/index.mts > config.mts`（源码 `resolveUserConfig`，dist/node chunk 内）。包装文件扩展名必须跟随用户胜出配置（config.js 用户 → config/index.js 才能遮蔽），`wrapperExtFor()` 已处理。若未来 vitepress 改变该顺序，托管失效时回退注入模式即可。
17. **官方 `vitepress init` 在非 TTY 下必失败**：它用 prompts 库，stdin 是管道时抛 `ERR_TTY_INIT_FAILED`（Node 20+ 实测）。所以向导的 stdin 应答主路径在多数环境走不通，**模板兜底才是实际生效路径**——直接渲染 `node_modules/vitepress/template/`（官方 init 用的同一份模板，含 `<% if (defaultTheme) %>` lodash 语法，`renderTemplate()` 只覆盖实际用到的语法）。不要试图给子进程造伪 TTY（需要第三方 PTY 依赖，违背零依赖）。
18. **spawn 带空格的可执行路径不能配 shell:true**：`process.execPath` 在 Windows 常是 `C:\Program Files\nodejs\node.exe`，shell:true 时 cmd 会在空格处截断报「'C:\Program' 不是内部或外部命令」。直接调 node 跑本地 vitepress bin 时必须 `shell:false`（SetupRunner.exec 的 useShell 参数）；只有 npm/npx 这类 .cmd 入口才需要 shell:true。
19. **dev 模式 `<title>` 恒为空**：VitePress dev 是客户端渲染，SSR 只在 build 时跑。验证配置是否生效必须用 `vitepress build` 后看 `dist/index.html`（或看 `<html lang>` 等 SSR 属性），curl dev 端口拿 title 会误判「没生效」。
20. **从源码里删属性，换行的取舍是二选一**：`adopt.ts` 删 `config.mts` 的遮蔽键时，若把「前置换行」和「本行行尾换行」都吃掉，会让上一行和下一行黏在一起；**更隐蔽的是：属性前面是 `//` 行注释时绝不能吃那个换行**，否则剩下的 `})` 会挤进注释行，整个配置变成语法错误（删完看着"还行"，一 build 才炸）。正确做法是先把间隔只有空白的相邻属性合并成一个 run，再按 run 统一决定换行，最后 `isBalanced()` 校验，不通过就不写盘。
21. **`npm overrides` 对 `npx` 冷启动无效**：npx 装的是发布出去的 tarball，`overrides` 只影响本仓库安装。要消掉传递依赖的 deprecation 警告，必须**直接升级那个依赖本身**（如 `@fastify/static` ^11），改完 `npm pack --dry-run` 复核体积。
22. **PowerShell 控制台会吞多字节 UTF-8**：中文旁边的换行/标点在控制台输出里可能显示成"两行黏在一起"或 `?`，**别据此判断字符串真的被改坏了**——用 `read` 工具看文件原文，或 `JSON.stringify()` 输出转义后的 `\n`。

## 八、已知限制与后置项（按规划文档约定，非 bug）

- 多项目管理、项目新建向导、首页自定义区块搭建器：规划明确后置。
- Markdown 编辑器：以可靠编辑保存为目标，未做 VitePress 专属语法补全。
- 侧边栏自动生成：目录名直接作分组名；同名分组不会自动合并进已有分组。
- 草稿标记只写 `draft: true` frontmatter，VitePress 原生不消费该字段（构建过滤需用户在 config 自行处理）。
- 导入导出仅覆盖 studio 管理的白名单字段（title/description/lang/base/themeConfig）。
- 栏目下拉（列表筛选 + 新增文章）统一用 `lib/columns.ts`：目录直接含任意 md 文件即「文章栏目」（覆盖仅有文章的 api/ 和仅有栏目页的空栏目）。
- 链接修正（files.ts fixLinksAfterMove）：相对路径（`./xxx`）精确修正；站点绝对路径（`/xxx`，含栏目页文章列表）按路由重写；目录移动时两者都按目录前缀/范围修正。文件与同名目录并存时放弃绝对路径改写（避免歧义），靠失效链接检测兜底。
- 发布 npm 包（files/bin 字段已就绪）：尚未做 npm publish 与版本管理。
