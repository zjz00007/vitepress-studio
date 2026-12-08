# VitePress Studio 架构与开发指南

> 本文档面向后续维护者（包括 AI 助手），读完即可上手添加 / 修改功能。
> 配套规划文档：`../VitePress可视化配置管理系统规划方案.md`

## 一、项目是什么

**VitePress Studio** = 轻量 CLI 工具 + 本地浏览器后台，用于可视化管理 VitePress 站点（配置、导航、侧边栏、内容、首页、构建、部署）。

核心设计理念（改动时不可违背）：

1. **文件系统即数据库**：不引入任何运行时依赖，所有操作直接读写原生 VitePress 项目文件。
2. **零侵入（托管优先）**：默认接入方式为「托管模式」——Studio 在 `.vitepress/config/index.<ext>` 生成一个包装配置，利用 VitePress 优先解析 `config/index.*` 于 `config.*` 的规则遮蔽用户配置，**不修改用户任何文件**；删除该包装文件即完全脱离。仅当用户已自建 `config/index.*`（遮蔽位被占）时降级为「注入模式」：`config.mts` 只被一次性注入两行（import + `...studioConfig` 展开合并）。两种模式下所有可视化配置都只写入 `.vitepress/studio.config.json`。
3. **变更预览硬绑定**：所有配置写入（studio.config.json）必须先走 diff 预览确认，用户确认才落盘。这不是可选项。
4. **侧边栏「只增不删」**：自动生成只追加尚不存在的条目，从不删除/重排已有条目；文件本身是唯一真相源。两条配套规则（都在 `autosidebar.ts`）：
   - **归属按链接前缀（目录）判定，不看 `text`**。原站分组名是中文栏目名（`规范与指南`），`generateSidebar` 产出的是目录名（`guide`），按 `text` 匹配必然失配 → 每次新增文章都会裂出一个只含该文章的英文重复组，且因为只增不删永远合不回去。目录归属不可用时（组内全是根级链接）才退回 `text` 匹配。平铺栏目（目录下没有子目录）产出的是裸链接，同样按目录归入已有分组，否则会落到分组外面变成顶层条目。
   - **落位先看该组自己的排序约定**：已有条目本身是 `date` 倒序（≥2 条有日期且递减）才按日期插入，复现原站 `sort((a,b)=>a.date<b.date?1:-1)` 的「新文章在前」；否则追加到末尾 —— `/solutions/`、`/tools/` 这类手写顺序的组不会被打乱。两种分支都只插入，已有条目之间的相对顺序不变。
   - 另有 `normRoute` 同页归一（`/tools/index` ≡ `/tools/` ≡ `/tools`），避免栏目首页被当成新条目重复收录。
5. **本地安全边界**：Fastify 只绑定 `127.0.0.1`；Host 校验（防 DNS rebinding）+ Origin 白名单（best-effort，非浏览器客户端无 Origin 放行）。
6. **备份优先**：所有写入路径前自动备份到 `.vitepress/.studio/backup/`，保留最近 20 次，可回滚。

侧边栏「归属 / 落位」的回归防线：`scripts/autosidebar.test.ts`（29 项，`npm test` 一起跑，含 `mergesIntoByDir` 这个「新分组」统一判据）；端到端口径见 `docs` 迁移副本上跑 `POST /api/sidebar/generate` 后断言 `mergedItems`。

## 二、运行与构建命令

```powershell
cd vitepress-studio
npm run build          # = build:client (vite) + build:server (tsc)
npm run build:client   # 产物 → dist/client
npm run build:server   # 产物 → dist/server
npm run start          # node bin/vp-studio.mjs
npm run dev:client     # Vite dev server（端口 5387，/api 代理到 4839）
npm run dev:server     # tsx watch
npm test               # 纯函数单测：lib/{headSlots,onboarding}.ts + scripts/{adopt,migrate,autosidebar,build,theme}.test.ts（无 Vue 依赖）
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
    ├── shared/colorScale.ts       # 品牌色阶派生纯函数（WCAG AA 收敛）+ buildPaletteCss（见 4.8）
    ├── shared/themePresets.ts     # 内置主题预设目录与 effectiveBrand（见 4.8）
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
    │   ├── adopt.ts               # ★ 遮蔽字段接管：mini JS scanner（含正则字面量）剥离顶层字面量键 + import() 读取键值（JSON 导入属性重试）+ 键形态探测（literal/动态）
    │   ├── migrate.ts             # ★ 迁移向导：目标项目 esbuild 求值快照 + 三栏分类（adopt/manual/keep）+ columns 播种 + features 建议（详见 4.7）
    │   ├── shell.ts               # 安全子进程封装：needsShell/quoteForShell/toShellCommand/spawnSafe（Windows .cmd + 参数转义）
│   ├── managed.ts             # ★ 托管模式：生成/检测/删除 .vitepress/config/index.<ext> 包装配置（遮蔽用户配置，零文件修改）；包装内嵌 features 运行时（llms.txt/SEO/sitemap，见 4.6；v3 起含 custom 态主题配色 head 注入，见 4.8）
│   ├── theme.ts               # ★ 主题管理生成态：marker/manifest/detectThemeState/planThemeFiles/syncThemeFiles/cleanupThemeFiles + theme-user.ts 用户扩展钩子播种（详见 4.8）
│   ├── setup.ts               # ★ SetupRunner：初始化向导（环境自检 → 官方 npm add -D vitepress → npx vitepress init，stdin 应答失败时降级复制官方 template 目录）
│   ├── setupTakeover.ts       # ★ 向导收尾自动播种：脚手架配置求值 → 播种 studio.config.json → 剥离遮蔽键 → 建托管入口（写前备份，失败回滚）
    │   ├── backup.ts              # BackupManager：时间戳备份/列表/回滚，支持目录与多文件唯一存储 + absent（本次才创建的文件，回滚时删除），保留 20 次
    │   ├── autosidebar.ts         # 侧边栏生成 + mergeAddOnly（只增不删核心算法：目录归属 + date 倒序落位 + 同页归一去重）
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
            │   ├── headSlots.ts       # ★ head 标签语义槽位模型：归属判定 / 分区 / 写回 / 冲突检测 / 脚本文本往返（serializeScripts↔parseScriptSnippets）/ JSON-LD 独立槽位（serializeJsonLd↔parseJsonLd，校验但不重排版）/ 跟踪 ID 识别与同步替换 / 分享地址改写 / base 与绝对地址换算
            │   └── onboarding.ts     # ★ 老项目接入引导纯函数：needsAttachPrompt 判定 + localStorage 提示状态（见 4.9）
            ├── views/             # 每个菜单项一个视图组件
            │   ├── ProjectView.vue      # 项目概览仪表盘（项目信息 + 快捷入口卡片，可 navigate 跳转；底部版权/版本条：`© 年份 VitePress Studio · v<版本>`，版本由 vite.config.client.ts 的 `define: __STUDIO_VERSION__` 构建期注入 package.json 的 version）；「接入方式」三态卡片：托管/注入/未接入，支持立即接入、切换到托管、退出托管；「迁移接管向导」按钮放在快捷入口卡片标题栏——原先挤在 status-line 里当 tiny secondary，接管已有站点的用户找不到；**老项目首次进入自动弹一次向导，关闭后降级为顶部引导卡片，见 4.9**）
            │   ├── SetupWizardView.vue  # ★ 初始化向导（全屏，setupRequired 时替代管理外壳）：环境检查 → 项目信息表单 → 官方命令确认 → 实时日志执行 → recheck（服务端自动播种配置，提示「配置已自动接管」）后进后台
            │   ├── SiteConfigView.vue   # 全局站点配置表单（顶部 sticky 分组锚点导航 + .card 分区；站点网址属基础信息、不藏在分享卡片里；关键词在基础信息卡、写入 head 的 meta keywords（headSlots keywords 槽位）；Logo 走图片库选择/上传；默认语言三选一，内置文案由系统自动写入 themeConfig，不暴露文案字段；「SEO 增强」卡片 = features 运行时开关（llms.txt / canonical+og / 自动摘要 / sitemap，仅托管模式可用））
            │   ├── NavStructureView.vue # 导航配置（顶部导航/侧边栏双 Tab，v-show 保持子视图挂载；Tab 内复用 NavEditorView 与 SidebarEditorView）
            │   ├── NavEditorView.vue    # 导航栏编辑（原型 nav-item 卡片风：拖拽 + 下拉分组 + 页面选择器）
            │   ├── SidebarEditorView.vue# 侧边栏编辑（原型 two-pane 双栏：左栏目列表 + 右编辑区 nav-item 卡片；发布流自动收录，扫描收录兜底；「其他/未关联」归集）
            │   ├── ColumnView.vue       # 栏目管理（原型 list-card 表格 + 新建栏目 NModal；中文名行内编辑）
            │   ├── ContentView.vue      # 内容管理（CMS 文章列表：搜索/目录筛选/新增/重命名/删除；点文章跳独立编辑页）
            │   ├── PostEditorView.vue   # 独立文章编辑页（原型 crumb + editor-bar/editor-area 卡片化容器；返回列表带脏数据确认；发布流在此）
            │   ├── HomeConfigView.vue   # VitePress 官方首页 home layout 表单/源码双模式（表单模式独立保存 index.md；字段标签在上、输入框在下）——挂在「主题管理 → 首页配置」Tab
            │   ├── ThemeView.vue        # ★ 主题管理（5 Tab：主题外观（预设+配色+实时预览）/首页配置（官方）/首页区块（cta/cards/gallery）/页脚/广告位；两级能力门控见 4.8；预设套用与配色走 ConfigSaveBar diff 流）
            │   ├── MediaView.vue        # 媒体资源页（图片库整页版：分类筛选/搜索/拖拽或点击上传/复制引用路径，逻辑与 ImageManagerModal 同源）
            │   ├── BuildView.vue        # 构建发布（原型 stat 统计卡 + 进度/产物构成 progress + logbox 日志；部署相关已拆出）
            │   ├── DeployView.vue       # 部署配置（原型平台 entry 选择卡 + code 预览确认写入：gh-pages workflow / vercel.json / netlify.toml + FTP 发布指引）
            │   ├── BackupView.vue       # 备份管理（原型 stat 卡 + list-card 表格 + 回滚二次确认）
            │   └── DiagnosticsView.vue  # 项目诊断（原型 summary-card 汇总 + list-card 表格 + 一键修复）
            └── components/
                ├── DiffPreviewModal.vue# 变更预览弹窗（保存流程必经，含冲突处理与注入确认）
                ├── MigrateWizardModal.vue# 迁移接管向导弹窗（三栏分类勾选 + features/托管开关 + diff 与改写后源码预览，对应 /api/migrate/*）
                ├── ConfigSaveBar.vue   # 表单页底部的放弃/保存按钮（复用 App.vue 注册的保存流程，替代全局浮动保存栏）
                ├── HeadEditor.vue      # 页面头部（Head）编辑：NForm 左标签布局（与其它表单一致），按「目的」分行——站点图标 / 分享图片（均为图片库选图或上传的单图块，不露路径输入框）/ 统计脚本 textarea / 结构化数据 JSON-LD textarea（与统计脚本分开：JSON-LD 是数据不是脚本，混在一起改统计代码时会被顺手改坏；校验不通过时暂停写回、不清空）；分享标题·描述·内容类型·卡片样式不单独配置（各平台抓不到 og:* 会回退到 <title> 与 meta description）；未归类的标签原样保留但不再提供编辑入口（页面只给提示条），落盘仍是 HeadConfig[]
                ├── PageSelectorModal.vue# 链接选择器（「站内页面」左栏目右文件双栏 +「自定义网址」Tab；栏目取自 /api/columns 与栏目管理同源；搜索时全站匹配，双击即选；emit 最终完整链接：站内 /xxx，外链原样，父视图直接写入不再补前缀）
                ├── CreatePostModal.vue  # 新增文章表单（标题/所属栏目/描述；文件名双模式：自动生成 ID 或自定义 ASCII 名称，禁中文）
                ├── ImageManagerModal.vue# 图片库弹窗（上传/画廊/插入），Markdown 编辑器与 Logo 共用；整页版见 MediaView
                ├── HomeBlocksEditor.vue # 首页区块编辑（cta/cards/gallery，draggable 整块排序 + 条目行内上下移，写 theme.homeBlocks）
                ├── MarkdownEditor.vue  # Vditor 编辑器封装（编辑/沉浸）+ 图片粘贴上传 + insertAtCursor；纯源码模式按需加载 SourceEditor（CodeMirror 6）
                └── FrontmatterPanel.vue# 页面属性表单 + 自定义字段 + SEO 预览卡片
```

## 四、核心数据流

### 4.1 配置保存流（最重要的流程，别破坏它）

```
视图组件直接改 store.config（reactive）→ markDirty() → 各表单页底部的 `<ConfigSaveBar>`（放弃 / 保存）出现
→ 用户点「保存」→ App.vue 注册的 saveHandler → POST /api/config/preview（传 cleanConfig(studio.config) + baseHash）
→ 返回 diff 数组 → DiffPreviewModal 展示（若未接入：canManage 时展示托管包装预览（默认展开，可「仅保存」），不可托管时回退展示注入预览）
→ 用户确认 → POST /api/config/apply（服务端：备份 → 写 studio.config.json → **冒烟构建**；托管模式下忽略 inject 参数）
→ 若选了「启用托管」再调 POST /api/managed/enable（可带 revertContent 同步还原 config.mts 注入）
→ 重新 GET /api/config 刷新 baseHash → onSaved() → refreshProject() 同步接入状态
```

- **冒烟构建（配置写完当场验证）**：三个配置写接口 `/api/config/apply`、`/api/shadow/apply`、`/api/migrate/apply` 写完盘都同步跑一次 `vitepress build` 并等结果（`index.ts` 的 `runSmokeTest()`，上限 240s），响应带 `smoke: SmokeResult`。不这么做的话，配置改坏了要等用户下次手动构建才炸 —— 那时早已离开保存现场，只能靠回忆「上次改了什么」归因。已有构建在跑时跳过（那次构建读的是改动前的配置，等它没意义）。
  - **写盘已经成功，构建失败不能伪装成「保存失败」**（用户会去重试一个已经写进去的保存），也不能只弹个成功（用户会以为配置没问题）。前端 `lib/smoke.ts` 的 `reportSmoke()`：通过 / 跳过 → 并进成功 toast 后缀；失败 / 超时 → 另开弹窗把日志尾部摊开 + 提示去「备份回滚」撤销。
  - 冒烟期间（约 10~30s）`DiffPreviewModal` 的确认按钮靠 `:busy` 锁住，否则可重复提交触发第二次构建。
  - 单测 `scripts/build.test.ts`（11 项，`npm test` 一起跑）：用假调度器覆盖 passed / failed / skipped / timeout 四态，重点是**进程起不来必须报 failed**、**日志里全是 `error` 字样但退出码 0 仍算通过**（只认退出码）、logTail 只取尾部 40 行。端到端另在迁移副本上验过：正常保存 passed、外部把 `config.mts` 改坏 → failed 且日志尾部带得出语法错误、恢复后再保存 passed。
- 接入模式由文件系统实时推导（`deriveAttachMode`：托管包装 > config 注入 > 未接入），不存 settings.json——包装文件被手动删除即自动回到未接入态。
- **向导站点自动播种（`server/setupTakeover.ts`）**：`POST /api/setup/recheck` 识别出新项目后，若 `studio.config.json` 不存在，自动用目标项目自带 esbuild 求值脚手架配置（`snapshotUserConfig`），把 `ADOPTABLE_KEYS` 中「源码里有声明 + JSON-safe」的键以当前生效值写入 studio.config.json、从原生配置剥离，再走 `planAttach` 建立合并入口（优先托管，不可托管则注入）；写前备份，任一步失败回滚。响应带 `seeded`（changed/keys/attachMode/backupId/reason），前端据此提示「配置已自动接管」。已有 studio.config.json 时跳过 —— 幂等且绝不覆盖用户数据。这样向导搭完就能直接在 Studio 改标题等配置，不需要手动点一次「遮蔽键接管」；回滚备份后再次 recheck 会重新播种。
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

`index.ts` 的 `runSmokeTest()` 复用同一个 `BuildScheduler`（`start()` → `waitUntilDone(240s)` → `status()` 取退出码），用于配置写盘后的冒烟构建，详见 4.1。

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
   ③ import() 带 cache-bust 读取键值，planShadowAdopt 算出 proposed（**一律以站点当前生效值写入**）
   ④ 返回 { keys, adopted, manual, diff, valueChanges, after, configHash }
→ Modal 展示 diff + 黄条提示「Studio 侧旧值会被生效值覆盖」→ POST /api/shadow/apply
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
- **接管是零变化的搬运**：合并走 `planShadowAdopt`，**一律以站点当前生效值写入** `studio.config.json`。理由：托管包装是 `{ ...studioConfig, ...userConfig }`、注入是 `...studioConfig` 展开在前，两种模式下 `config.mts` 的字面量键都胜出 —— 所以 `config.mts` 里那个值才是生效值，`studio.config.json` 同名的旧值一直被遮蔽、从未生效。反着用 Studio 旧值会静默改掉站点表现，且与 head 去重（丢 Studio 的）、buildEnd（用户最后跑）、迁移向导（`record[k] = cfg[k]`）的「用户值优先」原则相反。`valueChanges` 因此报告的是「Studio 侧旧值将被生效值覆盖」。

单测：`scripts/adopt.test.ts`（31 项，含 `planShadowAdopt` 合并语义，`npm test` 一起跑）+ `scripts/migrate.test.ts`（21 项，planAttach 合并入口规划 / detectShadowedConfigKeys 分词器遮蔽检测 / seedColumns 顶层+嵌套栏目播种）。

**遮蔽键检测（`detectShadowedKeys`）也走分词器**：先用 `detectShadowedConfigKeys` 定位配置对象、取其直接属性，避免正则命中注释、类型标注（`{ title: string }`）、正则字面量（`/^description:\s*/`）里的同名文本——这类误报会弹出黄色警告条，点开却提示「写法无法安全识别」。`parsed=false`（括号不闭合 / 定位不到对象）时回退旧正则，宁可多提示也不能漏报。`STUDIO_MANAGED_KEYS` 本体在 `studioConfig.ts`（project.ts 只做再导出），否则 project ↔ adopt 互相 import 会成环、`ADOPTABLE_KEYS` 顶层求值可能踩暂时性死区。

### 4.6 features 运行时（Studio 原生站点功能，仅托管模式）

`studio.config.json` 顶层 `features` 字段（`{ llms:{enabled,intro?}, seo:{perPageMeta,autoDescription}, sitemap:{enabled,lastmodFromFile} }`）由**托管包装文件内嵌的运行时**实现为 VitePress 构建钩子：

- `llms.enabled` → `buildEnd` 生成 `dist/llms.txt`（按顶层目录分节、栏目中文名取 `columns` 映射、标题取 H1、描述取 frontmatter 或正文首段、date 倒序）
- `seo.autoDescription` → `transformPageData` 对缺 description 的页面从正文首段提取（原地补 `pageData.frontmatter.description` 并返回 `{description}`，不改文章文件）
- `seo.perPageMeta` → `transformHead` 每页输出 canonical / og:url / og:title / og:description / twitter:url（绝对地址依赖顶层 `siteUrl`）
- `sitemap.enabled` → 生成 `sitemap:{hostname:siteUrl}`；`lastmodFromFile` 用 `transformItems` 按源文件 mtime 补 lastmod（无 git 兜底）

关键约束：

- 运行时始终内嵌在包装文件里（`buildWrapperContent` 生成，标记 `FEATURES_RUNTIME_MARKER`），**开关 features 只改配置+重新构建，无需重新生成包装**；旧包装缺标记时 `/api/config/apply` 自动刷新（写前备份）。改了运行时逻辑必须 bump 标记版本号，否则老包装不会被刷新。
- **绝不覆盖用户产物**：`llms` 的 `buildEnd` 是「Studio 先写、用户后跑」——用户自己写了 `llms.txt` 就以用户的为准；源码里已有 `public/llms.txt` 时 Studio 直接不写。
- **head 标签去重**：`seo.perPageMeta` 生成的标签先按身份（link→`rel`、meta→`property`/`name`）跟用户 `transformHead` 结果与静态 `head` 比对，重复的**丢 Studio 的、留用户的**——与「用户字面量键优先」的合并语义一致。必须自己去重：vitepress `mergeHead` 只在 prev↔curr 之间比对，`hasTag` 又只认 meta，同一数组内部的重复 canonical 会原样输出两份。
- vitepress `sitemap.transformItems` 收到的 `item.url` 是**相对路径**（如 `api/cli`，cleanUrls 决定带不带 .html），不是绝对 URL——求相对文件路径时两种都要处理。
- 注入模式无运行时：前端「SEO 增强」卡片在非托管态禁用并引导去项目概览启用托管；迁移向导里同样会提示（见 4.7）。

### 4.7 迁移向导（求值快照 + 混合接管，server/migrate.ts）

面向「接管别人已跑起来的 VitePress 项目」：把用户线上配置的核心数据吸收进 Studio 格式，**混合接管**——接管的键从 config 源码剥离、写入 studio.config.json；未接管/不支持的键原样保留、托管合并后照常生效。入口有两处：项目概览「快捷入口」卡片标题栏的「迁移接管向导」按钮（常驻），以及「配置被 config.mts 遮蔽」告警里的「改用迁移接管向导一次吸收全部」（正好是需要它的那一刻）。

- **求值引擎** `snapshotUserConfig`：用**目标项目自带的 esbuild**（`createRequire(root/package.json)` 解析，Studio 不依赖 esbuild）把 config 打包成临时 `.mjs` 后 `import()` 得完整快照（动态侧栏、模板字符串都已算好）。产物必须落在 config 同目录（`import.meta.url` 相对路径），读完即删。esbuild 缺失/失败回退 Node 原生加载（只有托管键）；defineConfig 传函数时以 build ctx 调用一次。
- **三栏分类**：✅ adopt（Studio 管理键 + JSON-safe + 可静态剥离；`dynamic=true` 表示值由运行时计算生成，接管即冻结为静态快照，前端需确认）；⚠️ manual（找不到声明/不可序列化/剥离失败，留在原文件）；❌ keep（钩子与 Studio 暂不管理的键，保留照常生效，locales 单列）。
- **附带动作**：columns 播种（`seedColumns` + `applyColumnsSeed`，不覆盖已有）——**数据源取求值快照的 nav/sidebar，与 themeConfig 是否被勾选接管解耦**（未勾选时侧边栏留在 config.mts 照常生效，但 proposed 里没有 sidebar，用它播种会一条都种不上、栏目管理整页退回英文目录名）；**两层**，因为 `scanColumns` 是递归的（目录直接含 md 即栏目）：① 顶层栏目 `/tech/` → `tech`，文案优先取 nav、否则退回首个分组文案；② 嵌套栏目 `tech/guide` → 分组的**目录标识**（`groupDirKey`，组内链接公共前缀）+ 分组自己的文案。只播 ① 的话，`tech/guide` 在栏目管理 / 新建文章 / 侧边栏编辑里都会 `label=null` 而退回英文目录名，`applyColumnLabels` 也拿不到 label。顶层已播的键不被分组文案覆盖（`规范与指南 ≠ 技术分享`）；`groupDirKey` 返回 null（组内全是根级链接 / 跨目录）则跳过。siteUrl 播种（用户没写 `siteUrl` 时取 `sitemap.hostname`，运行时本就有这个兜底，预览不体现会一直误报「请填写站点网址」）；featuresHint + featuresOwned（见下）；enableManaged（一并启用托管包装）。
- **合并入口是硬前提**（`planAttach`）：接管后 `studio.config.json` 必须被读到，否则刚接管的键会凭空失效。apply 与 preview 共用同一套规划，落点按优先级取一：① 已托管 → ② 勾选且可托管 → ③ 已注入 → ④ 注入降级（在 config 里补 `import studioConfig` + `...studioConfig,`）。四条全落空时返回 `attachError`，**在写盘前**拒绝执行。前端据 `attachMode` 展示实际生效方式，`inject` 时若勾了 features 会提示运行时没有载体。
- **featuresOwned vs featuresHint**：hint 是「检测到手写实现」，owned 是「Studio 版会被顶掉/跳过」（源码直接写 `llms.txt` → buildEnd 让位；已有 `transformHead` → 只补齐缺失标签；已有 `sitemap` → `!out.sitemap` 守卫整个跳过）。owned 的纯空操作项不再给勾选框，改用文字说明如实告知。
- **preview 可反复调**（keys/features/enableManaged 参数化），所有 after/diff/proposed 均由服务端按勾选键重新推导；apply 与遮蔽接管同一防线：configHash 乐观锁 + 服务端重剥离重算合并入口逐字比对 + 单份备份（config.mts + studio.config.json + 既有包装，本次新建的包装/配置记入 `absent`，回滚时一并删除）。
- **scanner 前置**：adopt.ts 的 mini tokenizer 必须识别**正则字面量**（`/` 前是标点/关键字才算正则起点；整体不透明跳过）——否则 `` /`([^`]+)`/ `` 里的反引号会把字符串配对带偏、整文件误判「括号不闭合」拒绝改写。

### 4.8 主题管理（内置预设皮肤，server/theme.ts + views/ThemeView.vue）

定位：官方默认主题之上的**数据驱动定制层**（预设皮肤），不做第三方 npm 主题。数据全部在 `studio.config.json` 顶层 `theme` 字段（`STUDIO_CONFIG_KEYS` 已加 `'theme'`，**不进** `STUDIO_MANAGED_KEYS`——它不是 VitePress 合法顶层键，无遮蔽/接管语义，先例同 `features`/`columns`）。结构：`{ preset, brand:{light,dark}, footer:{enabled,logo,copyright,icp,policeCode,links}, homeBlocks:[cta|cards|gallery], ads:{enabled,items:[{image,title,description,link}]} }`。

**两级能力模型**（`ProjectInfo.themeState`，project.ts 实时检测）：

- `free`/`studio`（无用户自有主题文件）→ **生成态**：`syncThemeFiles`（apply 写盘后自动调，幂等）生成 `.vitepress/theme/index.mts`（`extends DefaultTheme`）+ `theme/studio/{StudioLayout,HomeBlocks,StudioFooter}.vue` + `theme-data.mjs`（config.theme 派生的纯数据）+ `palette.css` + `studio.css`。富页脚走 `#layout-bottom` 插槽、首页区块走 `#home-features-after` 插槽（复刻 new 项目的定制形态）。所有生成文件首行带 `THEME_MARKER`；manifest 在 `.vitepress/.studio/theme-manifest.json`（`{version, themeDirCreated, files[]}`，files 为**相对 .vitepress** 的 POSIX 路径）。
- `custom`（用户已有 theme 文件）→ **降级态**：不生成任何文件（用户覆盖过入口的旧 Studio 文件转 custom 后由 sync 按 marker 删除、用户文件绝不碰）；配色经 features 运行时 v3 追加 `head`：`.vitepress/.studio/theme-palette.css` → `['style', {'data-studio':'theme-palette'}, css]`（静态 head 注入，SSR 输出，免 transformHead 链式组合）。所以 **custom 态配色仅托管模式可用**，前端置灰引导。

关键约束：

- **主题文件生命周期与托管/注入模式正交**：theme 是客户端文件，退出托管不删；`/api/config/apply` 每次都调 `syncThemeFiles`（内容比对后通常零写入），preview 返回 `themeSummary`（将创建/更新/删除的文件）并入 diff 弹窗的 files 列表。
- **文档组件的两条通路（用户内容不因接管受损）**：① 逐页 `<script setup>` import 组件——与主题无关，任何 `themeState` 下都可用（已 e2e 实测）；② 全局注册——生成入口 `theme/index.mts` 恒带 `import.meta.glob('../theme-user.{ts,mts,js,mjs}', { eager: true })` 并在 `enhanceApp` 里链式调用命中模块的 `enhanceApp`（`resolveThemeExtends` 会先调 DefaultTheme 的再调入口的）。钩子文件 `.vitepress/theme-user.ts` 放在 **theme 目录之外**：`detectThemeState` 只扫 `theme/`，所以它**不影响两级门控**（有它照样生成富页脚/区块）。生命周期三条规则：**播种仅在缺失时**（`planThemeFiles` 查 `findUserExt`，缺失才进 plan——已有 `.ts/.mts/.js/.mjs` 任一即算存在）；**不带 `THEME_MARKER`**（靠 sync 的 `existed && !isStudioThemeFile` 分支天然保护，用户改了绝不回写、清空主题也不删，是用户内容）；**清空主题时 theme-user.ts 保留**（下次启用主题重新播种逻辑自然衔接）。glob 零匹配返回空对象——文件不存在/被删都不炸构建，用户新建后**下次构建即生效**，无需回 Studio 保存。入口只在 `hasThemeContent` 时生成（空 theme 不播种，钩子无处挂载）。custom 态 Studio 不产入口，钩子由用户自有主题自理。回归锁：`scripts/theme.test.ts` 的「入口 glob」「仅缺失时播种」「不带标记」「不清空时保留/删除后重播种」「不影响门控」五组断言。
- **悬空 theme 目录 = 整站构建炸**（vitepress 源码 `themeDir = exists(.vitepress/theme) ? userThemeDir : DEFAULT`）：目录只要存在（哪怕没有 index 入口）`@theme/index` 就解析失败。所以 Studio 创建的目录记 `themeDirCreated`，清空主题时必须 rmdir（`scripts/theme.test.ts` 有回归锁）。
- **色阶派生** `shared/colorScale.ts`（前后端共用纯函数）：单 accent → `--vp-c-brand-1/2/3 + soft`，brand-1 对浅色模式白底 / 深色模式 `#1e1e1e` 步进逼近至 WCAG ≥4.5；`buildPaletteCss` 另按预设输出 hero 渐变 token、footer.enabled 时附 `.VPFooter{display:none}` 防双页脚。预设目录 `shared/themePresets.ts`（default 不改色 + ocean/forest/violet/rose/amber）。
- 前端 `ThemeView.vue` 5 Tab：**主题外观**（预设 + 品牌配色 + 实时预览，颜色集中一处）、**首页配置**（仅 VitePress 官方 hero/features，HomeConfigView 写 index.md，用自己的保存栏）、**首页区块**（CTA 横幅 / 卡片组 / 图片墙，HomeBlocksEditor 写 theme.homeBlocks）、**页脚**、**广告位**（官方 Carbon Ads + 自定义广告卡片）。两条保存流按 Tab 分开，全局 `ConfigSaveBar` 只在写 `studio.config` 的 Tab 显示，避免首页配置出现两个保存按钮。孤儿文件走 `POST /api/theme/cleanup`（先备份）。
- **广告位（始终并存，对齐 Pinia 官方站）**：官方部分只可视化 `themeConfig.carbonAds`（`code`/`placement`；`format` 本机 1.6.4 不消费，UI 置灰说明），写进 studio.config.json 后由托管包装 spread 给 VitePress，`__CARBON__` 构建宏自动生效——**不走 features 运行时、不需 bump `FEATURES_RUNTIME_MARKER`**。自定义部分存 `theme.ads`，由生成态主题的 `StudioAds.vue` 渲染进 `VPDocAside` 的 `#aside-ads-before` 插槽，**在原生 `VPDocAsideCarbonAds` 卡片上方**；**只保留图片与链接两个字段**（`StudioAdItem.title/description` 降级为历史字段：作图片 alt 与无图时的兜底文案，UI 不再提供输入），卡片即图片本身、整卡点击跳转，外链统一 `rel="sponsored noopener noreferrer" target="_blank"`。**单列铺满 aside 宽度**（两列时每张卡太窄、图片看不清），圆角 7px，**无「广告」角标**。两个限制在 UI 里如实说明：右侧 aside 在 <1280px（有侧栏）不显示（手机端看不到）；`custom` 态无法注入卡片（门控提示）。本机 1.6.4 的 `VPCarbonAds` 无加载失败回调，Carbon CDN 在国内失败会留空卡，但自定义卡片照常显示。回归锁：`scripts/theme.test.ts` 的「单列 CSS」「7px 圆角」「无角标」「空条目过滤」断言。
- **公安备案**：`footer.policeCode` 存用户填写的**完整备案文字**（如「陕公网安备 61040402000129 号」），与 ICP 备案一样只存文本；生成的 `StudioFooter.vue` 在其前面自动插入官方图标 `https://www.sssi.cn/images/beian.png`（加载失败隐藏图标，文字与链接保留），链接指向 `https://beian.mps.gov.cn/`。项目未上线，无需兼容旧版纯数字写法（`scripts/theme.test.ts` 有回归锁）。
- **首页区块 / 页脚的版心**：必须复刻官方 `VPHero`/`VPFeatures` 的几何——**外层留白 24 / 48(≥640) / 64(≥960)，内层 `max-width: 1152px; margin: 0 auto`**。旧写法把 24px 放在 1152 内侧，实际内容只有 1104px 且小屏留白与官方不齐；页脚旧 `max-width: 1280px` 同样对不齐。三者（hero/features/首页区块/富页脚）共用同一条 1152 内容列才显专业。**圆角统一 12px**（CTA / 卡片组 / 图片墙），CTA 用纯色 `--vp-c-bg-soft`、**不加渐变**；卡片组改为**横排版式**（左图标 + 右侧「两位序号 01 → 标题 → 描述」），刻意与官方 `VPFeatures` 的纵排特性卡拉开差异。卡片列数随条目数走 1/2/3/4（对齐官方 features grid），图片墙 2/3/4 列并支持说明浮层。富页脚只在 `frontmatter.layout === 'home'` 渲染——文档页带侧边栏时官方页脚本就隐藏，Studio 的也不该尴尬地出现在文末；`.studio-footer-info` 文案**右对齐**（`align-items: flex-end` + `text-align: right`，窄屏堆叠时靠 `align-self: stretch` 保持右缘）（`scripts/theme.test.ts` 回归锁）。模板改动不需要 bump manifest 版本：`syncThemeFiles` 按内容比对，下次 `/api/config/apply` 自动更新生成文件。

### 4.9 老项目首次接入引导（lib/onboarding.ts + views/ProjectView.vue）

**问题**：老项目（用了一段时间、`config.mts` 里有手写配置）首次进后台是「未接入」态，而接管向导的入口只是「快捷入口」卡片标题栏上的一个小按钮——**用户找不到**。上一次只是把按钮从 status-line 挪到标题栏（`ProjectView.vue` 里有那段注释），治标不治本：根因是进后台时没有任何东西告诉他「先做这一步，否则你改的配置不生效」。

**行为**：首次进入自动弹一次迁移接管向导；关闭后降级为概览页顶部的醒目引导卡片（三个按钮：运行向导 / 仅接入 / 不再提示）。

**触发判定必须精确**（`needsAttachPrompt`，四条全中才引导）：

```
setupRequired=false  ·  attachMode='none'  ·  configRelPath 非空  ·  studioConfigExists=false
```

- **`studioConfigExists` 是防误弹的关键**：新项目走初始化向导时 `setupTakeover` 会自动播种 `studio.config.json`，天然不满足 → 不弹；用户退出托管后再进来也不弹（配置文件还在）。已接入的项目 `attachMode ≠ 'none'` 同样排除。
- **向导一打开就会跑 `/api/migrate/preview`**（目标项目自带 esbuild 打包 + import 求值快照，有子进程开销），所以**绝不能每次进后台都弹**——这就是状态要持久化的原因。

**状态存 localStorage，键按项目根目录隔离**（`vp-studio:onboarding:<root>`），两个标记各自独立：

| 标记 | 置位时机 | 作用 |
| --- | --- | --- |
| `migratePrompted` | 向导弹窗被**任何方式**关闭（取消 / Esc / 应用成功） | 之后不再自动弹 |
| `cardDismissed` | 用户点卡片「不再提示」 | 不再显示引导卡片 |

- **点「不再提示」必须两个一起置**（`dismissAttachPrompt`）：只藏卡片的话 `migratePrompted` 仍是 false，下次刷新照样弹向导，与字面承诺自相矛盾。有回归锁。
- **异常路径宁可多弹一次，不可漏掉引导**：拿不到 localStorage（隐私模式）、存量内容不是 JSON、写入抛配额异常 → 一律退回「首次」状态或静默降级为内存态，**绝不崩、绝不静默丢引导**。
- 判定与状态读写全是纯函数（无 Vue 依赖），`ProjectView.vue` 只做接线；向导弹窗用 `:show` + `@update:show` 而非 `v-model`，因为关闭时要落 `migratePrompted` 标记。

单测 `scripts/onboarding.test.ts`（21 项，`npm test` 一起跑）：判定边界（已托管/已注入/向导态/无配置/已播种各自排除）、键按根隔离、patch 合并语义、「不再提示」两标记一起置、storage 为 null / 内容损坏 / 写入抛异常的降级路径。

## 五、REST API 一览（全部定义在 server/index.ts，按注释分组）

| 分组 | 端点 | 说明 |
| --- | --- | --- |
| 项目 | GET /api/project | 项目信息 + injected/managed/canManage/attachMode 状态；未识别到项目时返回 setupRequired: true |
| 配置 | GET /api/config · POST preview · POST apply · GET export | baseHash 乐观锁贯穿；apply 响应含 mode；托管模式下 apply 忽略 inject 参数；**apply 写盘后同步冒烟构建**（响应 `smoke`，详见 4.1）；preview 响应 `themeSummary`、apply 响应 `theme`（主题文件同步结果，详见 4.8） |
| 主题 | POST /api/theme/cleanup | 清理 theme/ 下带 Studio 标记但不在 manifest 的孤儿文件（body 传 `{}`，先备份），详见 4.8 |
| 托管 | GET /api/managed/preview | 返回 canManage + 包装文件完整内容 + 目标路径 + 需还原的 config.mts 内容（revertContent） |
| 托管 | POST /api/managed/enable | 生成包装配置；revertContent 与服务端剥离结果比对一致才写（防错写，写前备份） |
| 托管 | POST /api/managed/disable | 删除包装配置（先备份），config/ 目录清空后一并删除 |
| 注入 | GET /api/inject/preview | 返回注入后完整 config.mts 内容 |
| 注入 | — | 前端把 `injectedContent` 随 apply 提交，服务端校验含合并入口才写 |
| 遮蔽接管 | POST /api/shadow/preview · apply | 把 `config.mts` 里遮蔽 Studio 的字面量键接管进 `studio.config.json`；preview 返回 diff/valueChanges/after/configHash，apply 校验 configHash 与 after 逐字一致，双文件备份后双写，**写盘后同步冒烟构建**（详见 4.5） |
| 迁移接管 | POST /api/migrate/preview · apply | 求值快照混合接管：preview 按勾选键返回三栏分类 + after/diff/proposed/attachMode/attachError/featuresOwned（可反复调），apply 同 shadow 防线 + 合并入口规划（**写盘后同步冒烟构建**，详见 4.7） |
| 向导 | GET /api/setup/env | Node 版本 / 包管理器 / package.json / vitepress 检测 |
| 向导 | POST /api/setup/start · GET status | SetupRunner 执行官方命令序列（日志内存缓冲，2s 轮询）；仅未初始化时可用 |
| 向导 | POST /api/setup/recheck | 重跑 detectProject，成功后原地重建 ServerContext（停旧子进程/监听，管理器换新，SyncWatcher 实例复用保 SSE）；全新站点自动播种配置并建合并入口（响应 `seeded`，详见 4.1） |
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
5. **App.vue**：外壳为自写 CSS（对齐 `vitepress-studio-admin.html` 原型，全局类在 `styles/admin.css`）。menuGroups 按「概览/内容/站点/发布」分组（原型信息架构：导航+侧栏合并为「导航配置」，「主题管理」排在其下方；首页官方配置并入「主题管理」的「首页配置」Tab；部署/备份/诊断为独立菜单；媒体资源为独立页），viewMap/viewMeta 注册视图（`post-editor` 不在菜单）。顶部「预览站点」按钮：启动 dev 服务并轮询就绪后 `window.open` 新标签页，端口默认 5388。不做全局浮动保存栏：所有会改 `studio.config` 的页面（站点配置 / 导航配置 / 栏目管理，以及发布流程产生待保存侧栏配置的内容页/编辑页）在表单底部放 `<ConfigSaveBar>`，通过 store 的 `registerConfigActions` 复用 App.vue 的保存流程；主题管理的「首页配置」Tab 写的是 index.md，用 HomeConfigView 自己的保存栏，不叠加全局栏。若视图用了 `useMessage` 类能力，用 `createDiscreteApi`。视图内跳转用 store 的 `navigate(key)`（activeMenu 已入 store）。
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
9. **VitePress dev 预览端口**：默认 5388，前端 dev 用 5387。默认 5173 与早先的 5288/5289 都落在 Windows/Hyper-V/WSL 的保留段里（`netsh interface ipv4 show excludedportrange protocol=tcp` 可查，**重启后通常会重新分配同一段**，别指望重启解决）。端口被保留时表现为 `EACCES: permission denied 127.0.0.1:<port>`，不是「被占用」的 `EADDRINUSE`，换到排除段之外的端口即可。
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
23. **`.vitepress/theme/` 目录悬空 = 整站构建炸**：vitepress 只要发现该目录存在就用它当主题根并解析 `@theme/index`，目录里没有 index 入口直接报错。所以 Studio 生成主题文件时入口与子文件必须同批落盘，清空主题时目录空了必须 rmdir（`themeDirCreated` + `scripts/theme.test.ts` 回归锁）；robocopy 复制靶子时 `/XD dist` 会误伤 `node_modules/vitepress/dist`，补拷或改用更精确的排除。

## 八、已知限制与后置项（按规划文档约定，非 bug）

- 多项目管理、项目新建向导、首页自定义区块搭建器：规划明确后置。
- Markdown 编辑器：以可靠编辑保存为目标，未做 VitePress 专属语法补全。
- 侧边栏自动生成：已有分组按**目录前缀**归组（不再依赖 `text`，中文栏目名与英文目录名能对上）；**新**目录产生的新分组先用目录名，`columns` 里有该目录的中文名就换上 —— 判「是不是新分组」与合并同一口径（`mergesIntoByDir`，按目录归属，不再按文字各判一套）：会并进已有组就不改名（合并后沿用已有组文案），中文名已被别的分组占走也不改（否则改出第二个同名组，文字兜底会并错）。没播种过 `columns` 的新目录去栏目管理补映射（迁移时已有的嵌套栏目会由 `seedColumns` 自动播种，见 4.7）。栏目首页 `index.md` 不进侧边栏（与子目录里跳过 `index.md` 的规则一致；已有侧边栏里的栏目首页靠只增不删保留）。
- 草稿标记只写 `draft: true` frontmatter，VitePress 原生不消费该字段（构建过滤需用户在 config 自行处理）。
- 导入导出仅覆盖 studio 管理的白名单字段（title/description/lang/base/themeConfig）。
- 栏目下拉（列表筛选 + 新增文章）统一用 `lib/columns.ts`：目录直接含任意 md 文件即「文章栏目」（覆盖仅有文章的 api/ 和仅有栏目页的空栏目）。
- 链接修正（files.ts fixLinksAfterMove）：相对路径（`./xxx`）精确修正；站点绝对路径（`/xxx`，含栏目页文章列表）按路由重写；目录移动时两者都按目录前缀/范围修正。文件与同名目录并存时放弃绝对路径改写（避免歧义），靠失效链接检测兜底。
- 发布 npm 包（files/bin 字段已就绪）：尚未做 npm publish 与版本管理。
