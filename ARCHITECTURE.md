# VitePress Studio 架构与开发指南

> 本文档面向后续维护者（包括 AI 助手），读完即可上手添加 / 修改功能。
> 配置能力的配套清单见 `CONFIG-COVERAGE.md`；历史规划文档不再随仓库分发。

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

侧边栏「归属 / 落位」的回归防线：`scripts/autosidebar.test.ts`（`npm test` 一起跑，含 `mergesIntoByDir` 这个「新分组」统一判据）；端到端口径：复制一份 `../demo-docs` 作为迁移副本，跑 `POST /api/sidebar/generate` 后断言 `mergedItems`。

## 二、运行与构建命令

```powershell
cd vitepress-studio
npm run build          # = build:client (vite) + build:server (tsc)
npm run build:client   # 产物 → dist/client
npm run build:server   # 产物 → dist/server
npm run start          # node bin/vp-studio.mjs
npm run dev:client     # Vite dev server（端口 5387，/api 代理到 4839）
npm run dev:server     # tsx watch
npm test               # 单测：lib/{headSlots,onboarding}.ts + scripts/*.test.ts（含 zip / backup / diagnostics / build 等，无 Vue 依赖）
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
    ├── shared/columnPath.ts       # 栏目目录名校验 / 拼接 / 层级上限（MAX_COLUMN_DEPTH，前后端共用）
    ├── shared/features.ts         # ★ 功能扩展目录 + 启用判据 + 配置键名单（分组/文案/载体/主控件；resolveFeatureState 是「算不算启用」的唯一来源）（见 4.10）
    ├── shared/homeLayout.ts       # ★ 首页区块版式：HOME_SECTION_IDS + normalizeHomeOrder（缺省/未知/重复/部分列表统一归一，前后端共用）（见 4.10）
    ├── server/
    │   ├── cli/index.ts           # CLI 入口：参数解析、项目校验、启动服务、开浏览器
    │   ├── index.ts               # ★ Fastify 服务：安全钩子 + 全部 REST 路由（按 Phase 分组注释）
    │   ├── project.ts             # 项目识别（vitepressDir/config 版本/包管理器/injected 检测）
    │   ├── files.ts               # FileManager：目录树/读写/增删移动 + 移动时链接修正 + 路径防穿越/写入保护
    │   ├── pathUtils.ts           # 路径包含判断（srcDir / 项目根边界复用）
    │   ├── images.ts              # 图片库扫描/缩略图/删除（fs.promises 异步遍历 + ETag/304，见 4.12）
    │   ├── pages.ts               # 页面树扫描（/api/pages 与页面选择器共用，标题提取）
    │   ├── content.ts             # ContentManager：markdown 读写（gray-matter）+ 图片上传 + 文章列表增量缓存（PostIndex）+ 栏目结构 columnStats（复用文章索引，见 4.11）
    │   ├── columns.ts             # ★ 栏目结构扫描（scanColumnStats 目录轻量遍历 + applyColumnConfig 叠加中文名）+ 栏目页初始内容（见 4.11）
    │   ├── column.ts              # ★ 栏目页文章列表区块：扫描/分组/平铺渲染、逐级父栏目写入规划、多文件乐观锁（见 4.7/4.11）
    │   ├── studioConfig.ts        # studio.config.json 读写 + sha1 hash（乐观锁用）
    │   ├── diff.ts                # 纯对象深度 diff（点分隔路径 [i] 数组），diff 预览的数据源
    │   ├── inject.ts              # config.mts 入口注入（三种保守形态，复杂写法拒绝并给手动指引）+ stripInjectedContent 还原
    │   ├── adopt.ts               # ★ 遮蔽字段接管：mini JS scanner（含正则字面量）剥离顶层字面量键 + import() 读取键值（JSON 导入属性重试）+ 键形态探测（literal/动态）
    │   ├── configSnapshot.ts      # ★ 原生配置求值快照：目标项目 esbuild 打包 import + hash/TTL 缓存（迁移与向导播种共用，见 4.7）
    │   ├── attachPlan.ts          # ★ 合并入口规划：托管 / 既有注入 / 自动注入（写盘前硬前提，见 4.7）
    │   ├── migrateColumns.ts      # ★ 迁移栏目播种：从 nav/sidebar 推导中文栏目名（只播不改，见 4.7）
    │   ├── migrate.ts             # ★ 迁移向导编排：三栏分类（adopt/manual/keep）+ proposed 合成 + features 建议 + diff（详见 4.7）
    │   ├── shell.ts               # 安全子进程封装：needsShell/quoteForShell/toShellCommand/spawnSafe（Windows .cmd + 参数转义）
    │   ├── managed.ts             # ★ 托管模式：生成/检测/删除 .vitepress/config/index.<ext> 包装配置（遮蔽用户配置，零文件修改）；包装内嵌 features 运行时（llms.txt/SEO/sitemap，见 4.6；v3 起含 custom 态主题配色 head 注入，见 4.8）
    │   ├── theme.ts               # ★ 主题管理生成态：marker/manifest/detectThemeState/planThemeFiles/syncThemeFiles/cleanupThemeFiles + 自定义 CSS 生成/注入 + theme-user.ts 用户扩展钩子播种（详见 4.8）
    │   ├── setup.ts               # ★ SetupRunner：初始化向导（环境自检 → 官方 npm add -D vitepress → npx vitepress init，stdin 应答失败时降级复制官方 template 目录）
    │   ├── setupTakeover.ts       # ★ 向导收尾自动播种：脚手架配置求值 → 播种 studio.config.json → 剥离遮蔽键 → 建托管入口（写前备份，失败回滚）
    │   ├── backup.ts              # BackupManager：时间戳备份/列表/回滚，支持目录与多文件唯一存储 + absent（本次才创建的文件，回滚时删除），保留 20 次
    │   ├── autosidebar.ts         # 侧边栏生成 + mergeAddOnly（只增不删核心算法：目录归属 + date 倒序落位 + 同页归一去重）
    │   ├── links.ts               # 失效链接扫描（nav + sidebar）
    │   ├── diagnostics.ts         # 项目诊断（SEO/标题/前置 frontmatter）+ 一键修复
    │   ├── preview.ts             # PreviewScheduler：vitepress dev 子进程（iframe 预览用）
    │   ├── build.ts               # BuildScheduler：vitepress build 子进程 + 产物统计（异步、分批 stat）+ 退出清理
    │   ├── zip.ts                 # 纯 Node 跨平台目录打包（CRC32 + deflate，无 PowerShell 依赖；全异步、边压边写，路由以流回传）
    │   ├── deploy.ts              # 部署配置生成（gh-pages workflow / vercel.json / netlify.toml）
    │   └── sync.ts                # SyncWatcher：chokidar 监听 + SSE 推送（/api/events）
    └── client/
        ├── index.html
        └── src/
            ├── main.ts            # createApp + 引入全局布局样式 styles/admin.css
            ├── styles/admin.css   # ★ 全局设计系统（复用自 vitepress-studio-admin.html 原型）：token + 外壳布局 + page-head/card/grid/form-item/list-card/stat/summary/two-pane/editor/logbox/progress/code 等布局类（表格样式限定在 .list-card 内，不污染 NDataTable）
            ├── styles/features.css# 功能扩详情面板的共享样式（面板已拆成子组件，scoped 样式无法跨组件生效；随 FeaturesView 的异步 chunk 加载）
            ├── App.vue            # ★ 布局壳（自写 CSS，对齐原型）：顶栏（品牌+站点名入口+连接状态+预览站点）+ 分组侧栏（概览/内容/站点/发布，右缘圆形折叠按钮）+ 主区 page-head + 保存流程编排（diff 预览 / 注入 / 冲突）
            ├── store.ts           # ★ 全局 reactive state（config/project/pages/files/activeMenu）+ SSE 订阅
            ├── api.ts             # ★ fetch 封装（ApiError 带 status），全部端点定义
            ├── lib/               # 纯函数工具库（无 Vue 依赖，可单独跑测试）
            │   ├── nav.ts             # 导航/侧边栏链接反查标题（页面树 Map 缓存，见 4.12）、__uid 生成
            │   ├── columns.ts         # 栏目判定（目录含 md 即文章栏目）
            │   ├── headSlots.ts       # ★ head 标签语义槽位模型：归属判定 / 分区 / 写回 / 冲突检测 / 脚本文本往返（serializeScripts↔parseScriptSnippets）/ JSON-LD 独立槽位（serializeJsonLd↔parseJsonLd，校验但不重排版）/ 跟踪 ID 识别与同步替换 / 分享地址改写 / base 与绝对地址换算
            │   ├── onboarding.ts     # ★ 老项目接入引导纯函数：needsAttachPrompt 判定 + localStorage 提示状态（见 4.9）
            │   ├── smoke.ts          # ★ 冒烟构建结果展示：reportSmoke（通过/跳过并入成功 toast，失败/超时另开日志弹窗，见 4.1）
            │   ├── migrateSelection.ts # ★ 迁移向导增强功能勾选纯函数：预勾选 / 显隐 / 增量补丁（不整对象覆盖，见 4.7）
            │   └── localePresets.ts  # ★ 默认主题内置文案 + 搜索文案预设 + mergeTranslations（SiteConfigView 只负责写入，见 4.12）
            ├── composables/
            │   ├── featureState.ts   # ★ 功能面板共用判据：useFeatureContext / useCarrierAvailable / useFeatureOn（与 FeaturesView、App.vue 同一套 resolveFeatureState，见 4.10）
            │   ├── useBuildArtifacts.ts# ★ 构建状态轮询 + 产物 zip 下载（构建发布 / 部署配置共用，避免两页各写一份）
            │   ├── publishFlow.ts     # ★ 发布/同步共用流程：previewPublish / applyPublishPreview / applySidebarMerge（见 4.11）
            │   └── useImageLibrary.ts# ★ 图片库共享逻辑：上传 / 分类过滤 / 计数 / 删除 / 格式化（MediaView 与 ImageManagerModal 同源，见 4.12）
            ├── views/             # 每个菜单项一个视图组件
            │   ├── ProjectView.vue      # 项目概览仪表盘（项目信息 + 快捷入口卡片，可 navigate 跳转；底部版权/版本条：`© 年份 VitePress Studio · v<版本>`，版本由 vite.config.client.ts 的 `define: __STUDIO_VERSION__` 构建期注入 package.json 的 version）；「接入方式」三态卡片：托管/注入/未接入，支持立即接入、切换到托管、退出托管；「迁移接管向导」按钮放在快捷入口卡片标题栏——原先挤在 status-line 里当 tiny secondary，接管已有站点的用户找不到；**老项目首次进入自动弹一次向导，关闭后降级为顶部引导卡片，见 4.9**）
            │   ├── SetupWizardView.vue  # ★ 初始化向导（全屏，setupRequired 时替代管理外壳）：环境检查 → 项目信息表单 → 官方命令确认 → 实时日志执行 → recheck（服务端自动播种配置，提示「配置已自动接管」）后进后台
            │   ├── SiteConfigView.vue   # 全局站点配置表单（顶部 sticky 分组锚点导航 + .card 分区；站点网址属基础信息、不藏在分享卡片里；关键词在基础信息卡、写入 head 的 meta keywords（headSlots keywords 槽位）；Logo 走图片库选择/上传；默认语言三选一，内置文案由系统自动写入 themeConfig，不暴露文案字段；「官方广告」卡片 = themeConfig.carbonAds（VitePress 原生，自定义广告卡在「功能扩展」））
            │   ├── NavStructureView.vue # 导航配置（顶部导航/侧边栏双 Tab，v-show 保持子视图挂载；Tab 内复用 NavEditorView 与 SidebarEditorView）
            │   ├── NavEditorView.vue    # 导航栏编辑（原型 nav-item 卡片风：拖拽 + 下拉分组 + 页面选择器）
            │   ├── SidebarEditorView.vue# 侧边栏编辑（原型 two-pane 双栏：左栏目列表 + 右编辑区 nav-item 卡片；发布流自动收录，扫描收录兜底；「其他/未关联」归集）
            │   ├── ColumnView.vue       # 栏目管理（原型 list-card 表格 + 新建栏目 NModal（上级栏目下拉按栏目树缩进，可建二级/三级栏目，最多 3 级；创建后自动拉起保存确认）；中文名行内编辑；按顶级目录分组、子栏目缩进展示；逐栏目「自动列表」开关；「同步本栏目」预览后补齐 index.md 列表与侧边栏）
            │   ├── ContentView.vue      # 内容管理（CMS 文章列表：搜索/目录筛选/新增/重命名/删除；点文章跳独立编辑页）
            │   ├── PostEditorView.vue   # 独立文章编辑页（原型 crumb + editor-bar/editor-area 卡片化容器；返回列表带脏数据确认；发布流在此）
            │   ├── HomeConfigView.vue   # VitePress 官方首页 home layout 表单/源码双模式（表单模式独立保存 index.md；字段标签在上、输入框在下）——挂在「主题管理 → 首页配置」Tab
            │   ├── ThemeView.vue        # 主题管理（3 Tab：主题外观（预设+配色+实时预览+融合模式开关）/首页配置（官方，写 index.md）/自定义 CSS（覆盖官方样式，写 theme.customCss）；两级能力门控见 4.8；预设、配色与 CSS 走 ConfigSaveBar diff 流）
            │   ├── FeaturesView.vue     # ★ 功能扩展（主从双栏：左目录 + 状态点，右单面板详情（详情头与保存条均随页面滚动）；页面内容扩展 = 首页区块/价格方案/富页脚/广告位；构建增强 = llms/SEO/sitemap/robots；目录与主控件由 shared/features.ts 驱动；面板经 PANEL_COMPONENTS（Record<FeatureId, Component>，编译期护栏）按需挂载，见 4.10；窄屏目录折叠为下拉）
            │   ├── MediaView.vue        # 媒体资源页（图片库整页版：分类筛选/搜索/拖拽或点击上传/复制引用路径，逻辑与 ImageManagerModal 同源）
            │   ├── BuildView.vue        # 构建发布（原型 stat 统计卡 + 进度/产物构成 progress + logbox 日志；部署相关已拆出）
            │   ├── DeployView.vue       # 部署配置（原型平台 entry 选择卡 + code 预览确认写入：gh-pages workflow / vercel.json / netlify.toml + FTP 发布指引）
            │   ├── BackupView.vue       # 备份管理（原型 stat 卡 + list-card 表格 + 回滚二次确认）
            │   └── DiagnosticsView.vue  # 项目诊断（原型 summary-card 汇总 + list-card 表格 + 一键修复）
            └── components/
                ├── DiffPreviewModal.vue# 变更预览弹窗（保存流程必经，含冲突处理与注入确认）
                ├── MigrateWizardModal.vue# 迁移接管向导弹窗（三栏分类勾选 + features/托管开关 + diff 与改写后源码预览，对应 /api/migrate/*）
                ├── PublishModal.vue    # 发布预览弹窗（栏目页 indexWrites / 侧边栏合并 / 父栏目聚合，对应 /api/publish/*）
                ├── ColumnSyncModal.vue # 同步本栏目预览弹窗（requiresMarker / autoList / descendantArticles，对应 /api/columns/sync/*）
                ├── ConfigSaveBar.vue   # 表单页底部的放弃/保存按钮（复用 App.vue 注册的保存流程，替代全局浮动保存栏）
                ├── HeadEditor.vue      # 页面头部（Head）编辑：NForm 左标签布局（与其它表单一致），按「目的」分行——站点图标 / 分享图片（均为图片库选图或上传的单图块，不露路径输入框；选图后自动读真实尺寸写 `og:image:width/height`、`og:image:alt` 取站点标题，三者与 `og:image` 同属分享槽位，换图/清图一起变）/ 统计脚本 textarea / 结构化数据 JSON-LD textarea（与统计脚本分开：JSON-LD 是数据不是脚本，混在一起改统计代码时会被顺手改坏；校验不通过时暂停写回、不清空）；分享标题·描述·内容类型·卡片样式不单独配置（各平台抓不到 og:* 会回退到 <title> 与 meta description）；未归类的标签原样保留但不再提供编辑入口（页面只给提示条），落盘仍是 HeadConfig[]
                ├── PageSelectorModal.vue# 链接选择器（「站内页面」左栏目右文件双栏 +「自定义网址」Tab；栏目取自 /api/columns 与栏目管理同源；搜索时全站匹配，双击即选；emit 最终完整链接：站内 /xxx，外链原样，父视图直接写入不再补前缀）
                ├── SidebarItemCard.vue # 侧边栏条目卡片（递归组编辑；页面选择 emit pick，不自行补链接）
                ├── CreatePostModal.vue  # 新增文章表单（标题/所属栏目/描述；文件名双模式：自动生成 ID 或自定义 ASCII 名称，禁中文）
                ├── ImageManagerModal.vue# 图片库弹窗（上传/画廊/插入），Markdown 编辑器与 Logo 共用；整页版见 MediaView
                ├── HomeBlocksEditor.vue # 首页区块编辑（cta/cards/gallery，每类固定 1 组，组内条目行内上下移，写 features.homeBlocks；顶部「页面版式」拖拽排序写 features.homeOrder；图片墙支持说明字段，写入 alt 供底部说明常显）
                ├── PricingEditor.vue    # 价格方案编辑（写 features.pricing：区块标题/副标题 + 套餐卡片（名称/图标/价格/按钮/权益包含与否）；推荐档高亮）
                ├── features/            # ★ 功能扩展详情面板（各自读 store、订阅 useFeatureOn/useCarrierAvailable；同一时刻只挂载当前面板）
                │   ├── FooterPanel.vue     # 富页脚（Logo/版权/ICP/公安备案/自定义链接）
                │   ├── AdsPanel.vue        # 自定义广告位（图片条目 + 整卡跳转）
                │   ├── LlmsPanel.vue       # llms.txt 简介（留空自动复用站点描述）
                │   ├── SeoPanel.vue        # SEO 两个独立子开关（canonical / 自动摘要）
                │   ├── SitemapPanel.vue    # sitemap.xml（lastmod 来源）
                │   └── RobotsPanel.vue     # robots.txt（规则内容 + 自动 Sitemap 行）
                ├── MarkdownEditor.vue  # Vditor 编辑器封装（编辑/沉浸）+ 图片粘贴上传 + insertAtCursor；纯源码模式按需加载 SourceEditor（CodeMirror 6）
                ├── SourceEditor.vue    # CodeMirror 6 纯源码编辑器（由 MarkdownEditor 按需加载）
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
  - 单测 `scripts/build.test.ts`（`npm test` 一起跑）：用假调度器覆盖 passed / failed / skipped / timeout 四态，重点是**进程起不来必须报 failed**、**日志里全是 `error` 字样但退出码 0 仍算通过**（只认退出码）、logTail 只取尾部 40 行。端到端另在迁移副本上验过：正常保存 passed、外部把 `config.mts` 改坏 → failed 且日志尾部带得出语法错误、恢复后再保存 passed。
- 接入模式由文件系统实时推导（`deriveAttachMode`：托管包装 > config 注入 > 未接入），不存 settings.json——包装文件被手动删除即自动回到未接入态。
- **向导站点自动播种（`server/setupTakeover.ts`）**：`POST /api/setup/recheck` 识别出新项目后，若 `studio.config.json` 不存在，自动用目标项目自带 esbuild 求值脚手架配置（`snapshotUserConfig`），把 `ADOPTABLE_KEYS` 中「源码里有声明 + JSON-safe」的键以当前生效值写入 studio.config.json、从原生配置剥离，再走 `planAttach` 建立合并入口（优先托管，不可托管则注入）；写前备份，任一步失败回滚。响应带 `seeded`（changed/keys/attachMode/backupId/reason），前端据此提示「配置已自动接管」。已有 studio.config.json 时跳过 —— 幂等且绝不覆盖用户数据。这样向导搭完就能直接在 Studio 改标题等配置，不需要手动点一次「遮蔽键接管」；回滚备份后再次 recheck 会重新播种。
- **初始化向导的两条运行态约定**（`SetupWizardView.vue`）：① 环境自检对 npm/pnpm/yarn/bun **并行**探测（串行时每个最坏等 8s，四个就是半分钟）；② `onMounted` 先读 `GET /api/setup/status`——服务端仍在跑就直接恢复到「执行搭建」并按 `startedAt` 续算耗时，已完成则直接 recheck，避免刷新页面后重复点「开始执行」。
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

单测：`scripts/adopt.test.ts`（含 `planShadowAdopt` 合并语义，`npm test` 一起跑）+ `scripts/migrate.test.ts`（planAttach 合并入口规划 / detectShadowedConfigKeys 分词器遮蔽检测 / seedColumns 顶层+嵌套栏目播种）。

**遮蔽键检测（`detectShadowedKeys`）也走分词器**：先用 `detectShadowedConfigKeys` 定位配置对象、取其直接属性，避免正则命中注释、类型标注（`{ title: string }`）、正则字面量（`/^description:\s*/`）里的同名文本——这类误报会弹出黄色警告条，点开却提示「写法无法安全识别」。`parsed=false`（括号不闭合 / 定位不到对象）时回退旧正则，宁可多提示也不能漏报。`STUDIO_MANAGED_KEYS` 本体在 `studioConfig.ts`（project.ts 只做再导出），否则 project ↔ adopt 互相 import 会成环、`ADOPTABLE_KEYS` 顶层求值可能踩暂时性死区。

### 4.6 features 运行时（Studio 原生站点功能，仅托管模式）

`studio.config.json` 顶层 `features` 字段同时容纳两类扩展：页面内容扩展（`footer` / `homeBlocks` / `pricing` / `ads`，由生成的客户端主题文件承载，见 4.10）与构建增强（`llms` / `seo` / `sitemap` / `robots`，由**托管包装文件内嵌的运行时**实现为 VitePress 构建钩子，仅托管模式生效）。运行时只消费 `llms` / `seo` / `sitemap` / `robots`：

- `llms.enabled` → `buildEnd` 生成 `dist/llms.txt`（按顶层目录分节、栏目中文名取 `columns` 映射、标题取 H1、描述取 frontmatter 或正文首段、date 倒序）
- `seo.autoDescription` → `transformPageData` 对缺 description 的页面从正文首段提取（原地补 `pageData.frontmatter.description` 并返回 `{description}`，不改文章文件）
- `seo.perPageMeta` → `transformHead` 每页输出 canonical / og:url / og:title / og:description / twitter:url（绝对地址依赖顶层 `siteUrl`）
- 站点级派生标签（**与 features 开关无关**，`__siteHeadTags`）→ `og:type=website` / `og:site_name`（取 `title`）/ `og:locale`（`lang` 转下划线，`zh-CN`→`zh_CN`）/ `theme-color` 明暗两条（带 `media="(prefers-color-scheme: …)"`，按「手写 brand > 预设 brand > 官方默认」取色，取色表由 `shared/themePresets` 内联进运行时）；`llms.enabled` 时再补 `<link rel="describedby" href="{base}llms.txt">`（llms.txt v2 的发现链接，没有它 AI 引擎只能猜路径）。这些值永不过期，所以不写进 `studio.config.json`
- `sitemap.enabled` → 生成 `sitemap:{hostname:siteUrl}`；`lastmodFromFile` 用 `transformItems` 按源文件 mtime 补 lastmod（无 git 兜底）
- `robots.enabled` → `buildEnd` 生成 `dist/robots.txt`（正文取 `content`，留空用内置默认模板；`autoSitemap` 缺省开启，按 `siteUrl` 追加 `Sitemap:` 行，正文已手写 Sitemap 时跳过）

关键约束：

- 运行时始终内嵌在包装文件里（`buildWrapperContent` 生成，标记 `FEATURES_RUNTIME_MARKER`），**开关 features 只改配置+重新构建，无需重新生成包装**；旧包装缺标记时 `/api/config/apply` 自动刷新（写前备份）。改了运行时逻辑必须 bump 标记版本号，否则老包装不会被刷新。
- **构建期开关判据只有一处**：运行时里的 `__featureOn(f, id)` 由 `shared/features.ts` 的 `RUNTIME_SWITCH_PATHS` 内联生成（任一字段为 `true` 即视为启用，与前端 `resolveFeatureState().on` 同义；seo 的子开关另走 `__seoSwitch`）。开关表在**函数体内**求值——包装在 `export default` 处就执行配置，模块级 `var` 这时还没初始化（见坑 28）。生成 JS 里**不得**再直接写 `f.xxx.enabled`——那是 P2 收口前的老问题：前端绿点与构建产物各判一套，给功能加「有内容才算生效」时必然漂移。新增运行时功能 = 加路径 + bump `FEATURES_RUNTIME_MARKER`（`scripts/managed.test.ts` 有「v5 旧包装必须判为需刷新」的回归锁）。
- **绝不覆盖用户产物**：`llms` / `robots` 的 `buildEnd` 是「Studio 先写、用户后跑」——用户自己写了同名产物就以用户的为准；源码里已有 `public/llms.txt` / `public/robots.txt` 时 Studio 直接不写（`robots` 在写入前检查 `outDir/robots.txt` 是否已被 public 复制占位）。
- **head 标签去重**：`seo.perPageMeta` 与站点级派生标签都先按身份（link→`rel`、meta→`property`/`name`）跟用户 `transformHead` 结果与静态 `head` 比对，重复的**丢 Studio 的、留用户的**——与「用户字面量键优先」的合并语义一致（用户手写过 `theme-color` / `og:type` 就以用户的为准）。必须自己去重：vitepress `mergeHead` 只在 prev↔curr 之间比对，`hasTag` 又只认 meta，同一数组内部的重复 canonical 会原样输出两份。
- vitepress `sitemap.transformItems` 收到的 `item.url` 是**相对路径**（如 `api/cli`，cleanUrls 决定带不带 .html），不是绝对 URL——求相对文件路径时两种都要处理。
- 注入模式无运行时：前端「功能扩展 → 构建增强」在非托管态禁用并引导去项目概览启用托管；迁移向导里同样会提示（见 4.7）。

### 4.7 迁移向导（求值快照 + 混合接管，server/migrate.ts + configSnapshot/attachPlan/migrateColumns）

面向「接管别人已跑起来的 VitePress 项目」：把用户线上配置的核心数据吸收进 Studio 格式，**混合接管**——接管的键从 config 源码剥离、写入 studio.config.json；未接管/不支持的键原样保留、托管合并后照常生效。入口有两处：项目概览「快捷入口」卡片标题栏的「迁移接管向导」按钮（常驻），以及「配置被 config.mts 遮蔽」告警里的「改用迁移接管向导一次吸收全部」（正好是需要它的那一刻）。

- **求值引擎** `snapshotUserConfig`（`server/configSnapshot.ts`）：用**目标项目自带的 esbuild**（`createRequire(root/package.json)` 解析，Studio 不依赖 esbuild）把 config 打包成临时 `.mjs` 后 `import()` 得完整快照（动态侧栏、模板字符串都已算好）。产物必须落在 config 同目录（`import.meta.url` 相对路径），读完即删。esbuild 缺失/失败回退 Node 原生加载（只有托管键）；defineConfig 传函数时以 build ctx 调用一次。**快照按「配置源码 hash + 30s TTL」缓存**（`invalidateConfigSnapshot()` 可显式失效，apply 与向导播种写盘后调用）：迁移弹窗每切一次勾选都会 preview，实测小站热缓存 8ms / 冷启动约 2.8s，不缓存等于每次勾选都重跑 esbuild + 用户配置。导入的本地数据文件变更由 TTL 兜底。失败时 `ConfigSnapshot` 是可辨识联合（`ok=false` 只有 `reason`），不再靠 `config!` 断言。
- **preview 不复用全量 detect**：`/api/migrate/preview` 调 `detectProject(root, { skipPageCount: true })`，跳过 srcDir 全站遍历（预览不消费 `pageCount`，`/api/project` 也只用 detectProject 自带的轻量目录计数）；保底防线是 `hasStudioConfigEntry(before)` 判断合并入口（只认 import + 展开两行，注释里提到文件名不再误判），与 `checkInjected` 同源。
- **features 勾选是增量补丁**：迁移向导只发送 `llms/seo/sitemap` 的补丁，服务端 `mergeFeaturePatch` 与磁盘既有 `features` **浅合并**——勾一个增强功能不能把页脚/首页区块/价格方案/广告/robots 抹掉；取消勾选写 `enabled:false`（保留 intro 等字段），真正关闭。前端纯函数在 `client/src/lib/migrateSelection.ts`（`suggestedManagedFeatures` / `managedFeaturePatch` / `composeFeaturePatch`），`scripts/migrateSelection.test.ts` 锁住「取消后必须关掉」「补丁不碰其它 features」。
- **三栏分类**：✅ adopt（Studio 管理键 + JSON-safe + 可静态剥离；`dynamic=true` 表示值由运行时计算生成，接管即冻结为静态快照，前端需确认）；⚠️ manual（找不到声明/不可序列化/剥离失败，留在原文件）；❌ keep（钩子与 Studio 暂不管理的键，保留照常生效，locales 单列）。
- **附带动作**：columns 播种（`seedColumns` + `applyColumnsSeed`，`server/migrateColumns.ts`，不覆盖已有）。
  - **数据源**取求值快照的 nav/sidebar，与 themeConfig 是否被勾选接管解耦（未勾选时侧边栏留在 config.mts 照常生效，但 proposed 里没有 sidebar，用它播种会一条都种不上、栏目管理整页退回英文目录名）。
  - **两层**，因为 `scanColumns` 是递归的（目录直接含 md 即栏目）：① 顶层栏目 `/tech/` → `tech`，文案优先取 nav、否则退回首个分组文案；② 嵌套栏目 `tech/guide` → 分组的**目录标识**（`groupDirKey`，组内链接公共前缀）+ 分组自己的文案。
  - 只播 ① 的话，`tech/guide` 在栏目管理 / 新建文章 / 侧边栏编辑里都会 `label=null` 而退回英文目录名，`applyColumnLabels` 也拿不到 label。顶层已播的键不被分组文案覆盖（`规范与指南 ≠ 技术分享`）；`groupDirKey` 返回 null（组内全是根级链接 / 跨目录）则跳过。
  - siteUrl 播种（用户没写 `siteUrl` 时取 `sitemap.hostname`，运行时本就有这个兜底，预览不体现会一直误报「请填写站点网址」）；featuresHint + featuresOwned（见下）；enableManaged（一并启用托管包装）。
- **合并入口是硬前提**（`planAttach`，`server/attachPlan.ts`）：接管后 `studio.config.json` 必须被读到，否则刚接管的键会凭空失效。apply 与 preview 共用同一套规划，落点按优先级取一：① 已托管 → ② 勾选且可托管 → ③ 已注入 → ④ 注入降级（在 config 里补 `import studioConfig` + `...studioConfig,`）。四条全落空时返回 `attachError`，**在写盘前**拒绝执行。前端据 `attachMode` 展示实际生效方式，`inject` 时若勾了 features 会提示运行时没有载体。
- **featuresOwned vs featuresHint**：hint 是「检测到手写实现」，owned 是「Studio 版会被顶掉/跳过」（源码直接写 `llms.txt` → buildEnd 让位；已有 `transformHead` → 只补齐缺失标签；已有 `sitemap` → `!out.sitemap` 守卫整个跳过）。owned 的纯空操作项不再给勾选框，改用文字说明如实告知。
- **preview 可反复调**（keys/features/enableManaged 参数化），所有 after/diff/proposed 均由服务端按勾选键重新推导；apply 与遮蔽接管同一防线：configHash 乐观锁 + 服务端重剥离重算合并入口逐字比对 + 单份备份（config.mts + studio.config.json + 既有包装，本次新建的包装/配置记入 `absent`，回滚时一并删除）。
- **scanner 前置**：adopt.ts 的 mini tokenizer 必须识别**正则字面量**（`/` 前是标点/关键字才算正则起点；整体不透明跳过）——否则 `` /`([^`]+)`/ `` 里的反引号会把字符串配对带偏、整文件误判「括号不闭合」拒绝改写。

### 4.8 主题管理（内置预设皮肤，server/theme.ts + views/ThemeView.vue）

定位：官方默认主题之上的**外观定制层**（预设皮肤），不做第三方 npm 主题。数据在 `studio.config.json` 顶层 `theme` 字段（`STUDIO_CONFIG_KEYS` 已加 `'theme'`，**不进** `STUDIO_MANAGED_KEYS`——它不是 VitePress 合法顶层键，无遮蔽/接管语义，先例同 `features`/`columns`）。结构：`{ preset, brand:{light,dark}, compose }`。**页脚 / 首页区块 / 价格方案 / 自定义广告位已迁到 `features`**（见 4.10），`theme` 只负责外观。

**两级能力模型**（`ProjectInfo.themeState`，project.ts 实时检测）：

- `free`/`studio`（无用户自有主题文件）→ **生成态**：`syncThemeFiles`（apply 写盘后自动调，幂等）生成 `.vitepress/theme/index.mts`（`extends DefaultTheme`）+ `theme/studio/{StudioLayout,StudioHome,HomeBlock,StudioPricing,StudioFooter}.vue` + `theme-data.mjs`（config.theme 与 features 派生的纯数据，含 `homeOrder`）+ `palette.css` + `studio.css`。富页脚走 `#layout-bottom` 插槽；首页区块与价格方案统一由 `StudioHome` 按 `themeData.homeOrder` 排序后挂进 `#home-features-after` 插槽（复刻 new 项目的定制形态）。所有生成文件首行带 `THEME_MARKER`；manifest 在 `.vitepress/.studio/theme-manifest.json`（`{version, themeDirCreated, files[]}`，files 为**相对 .vitepress** 的 POSIX 路径）。
- `custom`（用户已有 theme 文件）→ **降级态**：不生成任何文件（用户覆盖过入口的旧 Studio 文件转 custom 后由 sync 按 marker 删除、用户文件绝不碰）；配色经 features 运行时 v3 追加 `head`：`.vitepress/.studio/theme-palette.css` → `['style', {'data-studio':'theme-palette'}, css]`（静态 head 注入，SSR 输出，免 transformHead 链式组合）。所以 **custom 态配色仅托管模式可用**，前端置灰引导。
  - **融合模式（custom 态的可选解）** `theme.compose=true`：生成一个**优先级更高的入口**（`index.mts` 遮蔽用户 `index.ts`；按 Vite 的 `mjs > js > mts > ts` 顺序选一个未被用户占用的扩展名，`index.mjs` 无法遮蔽时降级并说明），入口内部 `import userTheme from './index.ts'` 并 `extends: userTheme` + `...userTheme`，**保留用户的 enhanceApp / setup / 自定义 CSS / 全局注册组件**；只有需要首页区块/价格方案/页脚/广告时才把 `Layout` 换成 `StudioLayout`（仅配色时不动用户 Layout）。仍然不修改任何用户文件，关闭开关后 sync 按 marker 删除 Studio 入口即恢复。代价：换成 Studio Layout 后，用户自定义 Layout 里额外渲染的东西（典型是自写页脚）不再出现，需改用 Studio 富页脚；UI 在启用时二次确认并写明。`canComposeTheme()` 只认「入口可被遮蔽」的工程；`ThemeView` 的 `canAdvanced` 因此变为「无自定义主题或已启用融合」。

关键约束：

- **主题文件生命周期与托管/注入模式正交**：theme 是客户端文件，退出托管不删；`/api/config/apply` 每次都调 `syncThemeFiles`（内容比对后通常零写入），preview 返回 `themeSummary`（将创建/更新/删除的文件）并入 diff 弹窗的 files 列表。
- **文档组件的两条通路（用户内容不因接管受损）**：
  - ① 逐页 `<script setup>` import 组件——与主题无关，任何 `themeState` 下都可用（已 e2e 实测）。
  - ② 全局注册——生成入口 `theme/index.mts` 恒带 `import.meta.glob('../theme-user.{ts,mts,js,mjs}', { eager: true })` 并在 `enhanceApp` 里链式调用命中模块的 `enhanceApp`（`resolveThemeExtends` 会先调 DefaultTheme 的再调入口的）。
  - 钩子文件 `.vitepress/theme-user.ts` 放在 **theme 目录之外**：`detectThemeState` 只扫 `theme/`，所以它**不影响两级门控**（有它照样生成富页脚/区块）。
  - 生命周期三条规则：**播种仅在缺失时**（`planThemeFiles` 查 `findUserExt`，缺失才进 plan——已有 `.ts/.mts/.js/.mjs` 任一即算存在）；**不带 `THEME_MARKER`**（靠 sync 的 `existed && !isStudioThemeFile` 分支天然保护，用户改了绝不回写、清空主题也不删，是用户内容）；**清空主题时 theme-user.ts 保留**（下次启用主题重新播种逻辑自然衔接）。
  - glob 零匹配返回空对象——文件不存在/被删都不炸构建，用户新建后**下次构建即生效**，无需回 Studio 保存。入口只在 `hasThemeContent` 时生成（空 theme 不播种，钩子无处挂载）。custom 态 Studio 不产入口，钩子由用户自有主题自理。
  - 回归锁：`scripts/theme.test.ts` 的「入口 glob」「仅缺失时播种」「不带标记」「不清空时保留/删除后重播种」「不影响门控」五组断言。
- **悬空 theme 目录 = 整站构建炸**（vitepress 源码 `themeDir = exists(.vitepress/theme) ? userThemeDir : DEFAULT`）：目录只要存在（哪怕没有 index 入口）`@theme/index` 就解析失败。所以 Studio 创建的目录记 `themeDirCreated`，清空主题时必须 rmdir（`scripts/theme.test.ts` 有回归锁）。
- **色阶派生** `shared/colorScale.ts`（前后端共用纯函数）：单 accent → `--vp-c-brand-1/2/3 + soft`，brand-1 对浅色模式白底 / 深色模式 `#1e1e1e` 步进逼近至 WCAG ≥4.5；`buildPaletteCss` 另按预设输出 hero 渐变 token、`options.hideNativeFooter` 时附 `.VPFooter{display:none}` 防双页脚（页脚已迁到 features，故单独传参）。预设目录 `shared/themePresets.ts`（default 不改色 + ocean/forest/violet/rose/amber）。
- **自定义 CSS（等价 VitePress 官方文档的 `theme/custom.css`）**：`theme.customCss` 存完整 CSS 文本，用来重置/覆盖官方主题样式与 CSS 变量。**载体与配色同源**：
  - `free`/`studio` 或 `custom + compose` → 生成 `theme/studio/custom.css`（带 `THEME_MARKER`），由入口在 `studio.css` / `palette.css` 之后**最后 import**（后写覆盖先写；`custom.css` 自身不算布局需求，不会替换用户 Layout）；
  - `custom` 非融合态 → 不碰用户主题目录，CSS 与 palette 合并写 `.studio/theme-palette.css`，由托管运行时注入 `<head>`（仅托管模式；注入模式没有运行时，UI 如实提示）；
  - 空白字符串视为未配置，不生成空文件；清空后 `syncThemeFiles` 按 manifest 删除旧生成文件 / 注入文件；`isValidTheme` 只接受字符串。回归锁在 `scripts/theme.test.ts`（生成位置、引入顺序、「仅 CSS 也生成入口」、custom 注入合并、空白不生成）。
- 前端 `ThemeView.vue` 3 Tab：**主题外观**（预设 + 品牌配色 + 实时预览，颜色集中一处）、**首页配置**（仅 VitePress 官方 hero/features，HomeConfigView 写 index.md，用自己的保存栏）、**自定义 CSS**（CodeMirror CSS 编辑器，写 `theme.customCss`）。保存流按 Tab 分开，全局 `ConfigSaveBar` 只在「主题外观 / 自定义 CSS」显示，避免首页配置出现两个保存按钮。页脚 / 区块 / 价格方案 / 广告等非原生功能在「功能扩展」（见 4.10）。孤儿文件走 `POST /api/theme/cleanup`（先备份）。
- **广告位（始终并存，对齐 Pinia 官方站）**：
  - 官方部分只可视化 `themeConfig.carbonAds`（`code`/`placement`；`format` 本机 1.6.4 不消费，UI 置灰说明；入口在「站点配置 → 官方广告」），写进 studio.config.json 后由托管包装 spread 给 VitePress，`__CARBON__` 构建宏自动生效——**不走 features 运行时、不需 bump `FEATURES_RUNTIME_MARKER`**。
  - 自定义部分存 `features.ads`，由生成态主题的 `StudioAds.vue` 渲染进 `VPDocAside` 的 `#aside-ads-before` 插槽，**在原生 `VPDocAsideCarbonAds` 卡片上方**；**只保留图片与链接两个字段**（`StudioAdItem.title/description` 降级为历史字段：作图片 alt 与无图时的兜底文案，UI 不再提供输入），卡片即图片本身、整卡点击跳转，外链统一 `rel="sponsored noopener noreferrer" target="_blank"`。
  - 样式：**单列铺满 aside 宽度**（两列时每张卡太窄、图片看不清），圆角 7px，**无「广告」角标**。
  - 两个限制在 UI 里如实说明：右侧 aside 在 <1280px（有侧栏）不显示（手机端看不到）；`custom` 态无法注入卡片（门控提示）。
  - 本机 1.6.4 的 `VPCarbonAds` 无加载失败回调，Carbon CDN 在国内失败会留空卡，但自定义卡片照常显示。
  - 回归锁：`scripts/theme.test.ts` 的「单列 CSS」「7px 圆角」「无角标」「空条目过滤」断言。
- **公安备案**：`footer.policeCode` 存用户填写的**完整备案文字**（如「陕公网安备 61040402000129 号」），与 ICP 备案一样只存文本；生成的 `StudioFooter.vue` 在其前面自动插入官方图标 `https://www.sssi.cn/images/beian.png`（加载失败隐藏图标，文字与链接保留），链接指向 `https://beian.mps.gov.cn/`。项目未上线，无需兼容旧版纯数字写法（`scripts/theme.test.ts` 有回归锁）。
- **首页区块 / 价格方案 / 页脚的版心**：必须复刻官方 `VPHero`/`VPFeatures` 的几何。
  - **留白与内容列**：外层留白 24 / 48(≥640) / 64(≥960)，内层 `max-width: 1152px; margin: 0 auto`。旧写法把 24px 放在 1152 内侧，实际内容只有 1104px 且小屏留白与官方不齐；页脚旧 `max-width: 1280px` 同样对不齐。四者（hero/features/首页区块/价格方案/富页脚）共用同一条 1152 内容列才显专业。
  - **圆角与 CTA**：圆角统一 12px（CTA / 卡片组 / 图片墙 / 套餐卡片），CTA 以纯色 `--vp-c-bg-soft` 为底、**不铺满整块彩色渐变大底**（仅在 `::before` 加一层 `--vp-c-brand-soft` 顶部柔光做氛围）。
  - **卡片组**：横排版式（左图标 + 右侧「两位序号 01 → 标题 → 描述」，序号用品牌色 + 短横线），刻意与官方 `VPFeatures` 的纵排特性卡拉开差异；**卡片图标按「图片路径 / Emoji·文本」分流渲染**（`isImageIcon()` 判定，emoji 走 `.studio-card-emoji`，绝不塞进 `<img src>`）。
  - **列数**：卡片列数随条目数走 1/2/3/4（对齐官方 features grid），图片墙 2/3/4 列、**说明常显**（不再依赖 hover，触屏也能看到），带链接的图片悬停浮出跳转角标；价格方案用 `auto-fit minmax(220px,1fr)` 自适应 1~4 列，推荐档品牌色描边 + 角标 + 主色按钮，权益项用「✓ / −」区分包含与未包含。
  - **富页脚**：只在 `frontmatter.layout === 'home'` 渲染——文档页带侧边栏时官方页脚本就隐藏，Studio 的也不该尴尬地出现在文末；`.studio-footer-info` 文案**右对齐**（`align-items: flex-end` + `text-align: right`，窄屏堆叠时靠 `align-self: stretch` 保持右缘）（`scripts/theme.test.ts` 回归锁）。模板改动不需要 bump manifest 版本：`syncThemeFiles` 按内容比对，下次 `/api/config/apply` 自动更新生成文件。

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

### 4.10 功能扩展（Studio 非原生功能的统一入口，shared/features.ts + views/FeaturesView.vue）

**定位**：把 Studio 在 VitePress 原生之外提供的功能从「主题管理」里剥出来，集中到独立的「功能扩展」页，并为后续新增功能提供固定落点。**不是第三方插件市场**——不安装 npm 包、不加载外部代码，仍是「内置功能的开关」。

**两类载体（数据都在 `studio.config.json` 顶层 `features`）**：

| 载体 | 功能 | 实现 | 门控 |
| --- | --- | --- | --- |
| 生成态客户端主题文件 | `homeBlocks` / `pricing` / `footer` / `ads` | `server/theme.ts` 生成 `theme/studio/*.vue` + `theme-data.mjs` | 无自定义主题，或 custom 态已启用融合模式 |
| 托管包装内嵌运行时 | `llms` / `seo` / `sitemap` | `server/managed.ts` 的 features 运行时（见 4.6） | 仅托管模式 |

- **数据模型**：`theme` 只留外观（`preset` / `brand` / `compose`）；页脚/区块/价格方案/广告迁入 `features`。`features` 因此不再「仅托管模式生效」——按各功能自己的载体生效，运行时只消费 `llms`/`seo`/`sitemap`（多出的键被忽略）。
- **首页区块 = 每类固定 1 组 + 统一版式顺序**：`cta` / `cards` / `gallery` 各最多一组，编辑器不再提供「添加第 N 组」与整块拖拽；卡片组/图片墙打开时若发现历史多组，会把条目合并进第一组并让保存前 diff 展示去重结果。组内条目仍可上下移。**四个首页区块（含价格方案）的渲染顺序由 `features.homeOrder` 决定**：`HomeBlocksEditor` 顶部「页面版式」用 vuedraggable + ↑/↓ 调整，顺序变化只写 `homeOrder` 并走 diff 保存流；价格方案面板给「调整位置」入口切回版式卡片。数据规则：字段缺失 / 未知 id / 重复 / 只写一部分都由 `shared/homeLayout.ts` 的 `normalizeHomeOrder` 归一到「去重、补缺、追加到末尾」，缺省结果等于旧版顺序；关闭或无内容的区块渲染时跳过但保留位置。富页脚（`layout-bottom`）与广告位（`aside`）不在同一插槽，不参与排序。`homeOrder` 是 features 顶层的**非功能键**（登记在 `FEATURE_EXTRA_KEYS`），不进 `FEATURE_IDS`——左栏目录 / 状态点 / 面板注册表都不该出现它。
- **价格方案**：`features.pricing` = 区块标题/副标题 + `plans[]`；套餐含名称、图标（图片 / Emoji·文本分流）、适用说明、价格与后缀、价格说明、按钮文字/链接、`recommended` 推荐档、`features[]` 权益（`included=false` 显示为灰色未包含）。由 `StudioPricing.vue` 渲染在 `#home-features-after`（首页区块之后），推荐档用品牌色描边 + 角标 + 主色按钮。
- **富页脚**：`features.footer` 的每条链接都带「选页面」按钮（复用 `PageSelectorModal`，站内返回 `/xxx`、外链/mailto 原样，不再由调用方补前缀）；`text` 必填、`link` 可留空——留空时 `theme-data.mjs` 仍保留该条，`StudioFooter.vue` 用 `span` 渲染纯文字而不是空 `<a>`。别把过滤条件写成 `l.text && l.link`，那会让「只填文字」的链接整条消失（历史 bug，`scripts/theme.test.ts` 有回归锁）。
- **目录元数据 + 判据** `shared/features.ts`：`FEATURE_GROUPS` 描述分组、文案、`carrier`，每个功能还带 `key`（详情面板选中标识）、`icon`（左栏图标）、`summary`（详情头一句话）与 **`master`（详情头主控件形态：`switch` 单开关 / `count` 只显示计数 / `none`）**；`canUseCarrier` / `carrierDisabledReason` / `resolveFeatureState` / `collectUnavailableFeatures` 是 UI 门控与保存预检共用的纯函数。FeaturesView 的左栏目录与状态点、详情头主控件、门控提示，以及 App.vue 的保存前警告都由它驱动。**新增功能 = 登记目录（key/icon/summary/master）+ 登记 `FEATURE_CONFIG_KEYS` + 补 `resolveFeatureState` 判据 + 补详情面板**（见 CONFIG-COVERAGE「新增配置时的同步点」）。

- **启用判据只有一份（P0 收口，别再加第二套）**：
  - `resolveFeatureState(config, id)` 返回 `{ on, effective }`。**`on`** = 用户视角的「已启用」（开关打开 / 区块有条目）——左栏绿点、详情头开关、`collectUnavailableFeatures` 都看它；**`effective`** = 真的会生效（广告无图无链接、价格方案无有效套餐时为 false）。`isFeatureEnabled` 保留为 `effective` 的兼容别名。
  - 这解决的是「开关开着却显示未启用」与「配置保存成功、功能没渲染」两头的漂移：之前 `shared/features.ts` / `FeaturesView.featureOn` / `theme.ts` 的 `hasThemeContent` + `planThemeFiles` + `pricingHasContent` 各自实现过判据，广告条目为空时三处结论不一致。
  - 主题生成因此**只在 `effective` 时产出布局与数据**：广告只有历史 `title` 字段（渲染不出卡片）不再生成 `StudioLayout`/`theme-data`；价格方案无有效套餐同理。`scripts/theme.test.ts` 有回归锁。
  - 详情头主控件不再有 `activeId === 'a' || 'b' || …` 硬编码列表：`master === 'switch'` 走统一 `setFeatureEnabled`（只改 `enabled`，保留同对象其它字段），`count` 走 `featureCountLabel`。
  - 结构校验的白名单也从同一处派生：`FEATURE_CONFIG_KEYS`（逐功能键）+ `FEATURE_ITEM_KEYS`（页脚链接 / 套餐 / 套餐权益 / 广告条目）。未知功能 id 或未知键直接 400，不再被静默丢弃后再落盘。
  - **详情面板 = 注册表（P1）**：`FeaturesView.vue` 里 `PANEL_COMPONENTS: Record<FeatureId, Component>` 是唯一映射，模板只有一个 `<component :is="activePanel" />`。新增功能漏接面板会**编译失败**（此前模板里的 `v-show` 分支漏写只会「点进去一片空白」）；面板实现放在 `components/features/*.vue`，各自用 `composables/featureState.ts` 的 `useFeatureOn` / `useCarrierAvailable` 取判据，不再自己读 `enabled`。`scripts/features.test.ts` 额外扫源码 + 断言面板文件存在、注解未被退化成 `Record<string, Component>`。
- **布局：主从双栏**（`FeaturesView.vue` 头注释有完整理由）。左栏是 `FEATURE_GROUPS` 目录，每项右侧一个状态点：绿=已启用、灰=未启用、黄=「已启用但当前不生效」（custom 主题没开融合模式 / 退出托管）、锁=载体不可用（仍可点开看原因和跳转按钮）。右栏一次只显示一个功能的详情，面板**按需挂载**（`<component :is>` 只实例化当前面板）——此前用 `v-show` 让所有编辑器常驻，重型面板会一起初始化；代价是切面板时编辑器内部状态（滚动位置等）会重置，这是有意的取舍。详情头与保存条都不做吸顶/吸底，随页面一起滚动（保存条靠 `margin-top: auto` 落到面板底部）。窄屏（≤900px）左栏折叠成 `NSelect`，选项带「功能名 · 状态」。
- **主控件必须诚实，不做假统一开关**：页脚/价格方案/广告/llms/sitemap 用开关；首页区块没有 `enabled` 字段，用「N 个区块」计数 + 编辑器内添加；SEO 是两个独立子开关，用 `1/2 项开启` 计数 chip。价格方案开关开着但没有套餐时，左栏给「无套餐」黄字。广告位左栏状态只看 `ads.enabled`（开关开着就是「已启用」），条目为空另给「无广告」黄字——否则用户打开开关却看到「未启用」。载体/文件位置等技术细节收进详情底部的 `<details>`，不占主界面。
- **服务端** `isValidTheme` 缩到外观三字段；新增 `isValidFeatures`（`server/studioConfig.ts`）承载页脚/区块/价格方案/广告 + 构建增强的完整结构校验，`index.ts` 的 `isValidConfig` 直接调用它。
- **主题生成器（P1 注册表化）**：`theme.ts` 里 `THEME_WIDGETS`（组件源码 + 布局插槽 + 模板行 + 可选注释）同时生成 `StudioLayout.vue` 与落盘文件清单，插槽顺序、`v-if` 条件、注释都在一条记录里；首页四个区块只登记一条 `StudioHome`（顺序运行时按 `themeData.homeOrder` 决定），它 import 的 `HomeBlock.vue` / `StudioPricing.vue` 单独落盘。`THEME_DATA_BUILDERS` 对应 `theme-data.mjs` 的 `footer/homeBlocks/homeOrder/pricing/ads` 五段（键顺序即生成 JSON 的字段顺序）。新增页面内容功能只需「加一条 widget + 加一条 builder + 把 id 加进 `THEME_CARRIED_FEATURES`」，不再同时改「常量 + 落盘列表 + 布局 import + 布局插槽」四处（漏一处就静默不渲染）。生成条件统一用 `effective`：布局与数据只在真有内容时产出；`buildPaletteCss` 的「隐藏原生页脚」仍由 `{ hideNativeFooter }` 显式传入（页脚已不属于 `theme`）。
- **官方 Carbon Ads 归位**：`themeConfig.carbonAds` 是 VitePress 原生键，入口移到「站点配置 → 官方广告」；自定义广告卡（非原生）留在「功能扩展」。
- **保存前提示**：`App.vue` 打开保存流时用 `collectUnavailableFeatures` 扫描「已启用但当前载体不可用」的功能，与服务端 `themeSummary.skipped` 一起显示在 `DiffPreviewModal` 的黄色警告里；apply 后若 `theme.skipped` 仍在，再补一条 warning toast。避免「配置已保存、功能却没生效」的静默失败。

- **回归锁**：`scripts/theme.test.ts` 覆盖 `isValidTheme` 拒绝非外观字段、`isValidFeatures` 两类校验、`buildPaletteCss({hideNativeFooter})`、以及「关闭全部内容扩展 → 布局文件移除、palette 保留且不含 `.VPFooter`；恢复后重新生成」；`scripts/features.test.ts` 覆盖目录 id/key 唯一、图标与 summary 非空、`master` 与配置键名单一致（switch 必须允许 `enabled`）、两类载体门控、`on`/`effective` 语义分离、`setFeatureEnabled` 保留同对象字段、`featureNavMeta` 的「无广告 / 无套餐」警告、以及 **PANEL_COMPONENTS 映射与面板文件/判据来源的源码扫描**。

### 4.11 内容管理 / 栏目管理的读路径（共享索引 + 缓存）

两块功能都只读文件系统，性能关键在「不要重复解析 Markdown」：

- **文章索引 `PostIndex`**（`content.ts`）：`listPosts()` 冷启动全量扫描一次，之后只重读 chokidar / 本地写入标记的脏路径，5 分钟兜底全量重建。`/api/posts` 热路径 <1ms（1000 篇实测），前端直接全量拿列表做本地搜索 + 20 条分页。
- **栏目结构 `columnStats()`**（`content.ts` + `columns.ts` 的 `scanColumnStats`）：目录树只做一次轻量 `readdir`，**文章数直接复用 `PostIndex`**（按目录聚合非草稿文章），不再为每个目录重新 `matter()` 解析。中文名 / autoList 由 `applyColumnConfig()` 在返回前按当前配置叠加——改中文名不需要重扫磁盘。
- **失效边界**：`markPostPathChanged()` 第一行就清空栏目缓存（任何文件变动都可能影响结构）；`/api/columns/create`、`/api/columns/delete`、栏目页写入（`applyIndexWrites`）这类不经过文章索引的路径显式调 `invalidateColumnStats()`。`scanColumns()` 保留为纯函数兜底（单测用），服务端请求不要退回它。
- **显示名解析唯一入口**：前端 `lib/columns.ts` 的 `createColumnLabelResolver(labels, 'full' | 'leaf')`——最长前缀命中中文名，未命中按显式 fallback（内容管理看全路径，栏目管理看末段）。不要在各视图里再写 `label ?? dir.split('/')[0]`。
- **发布只请求一次 preview**：旧的 `publishCheck → publishPreview` 会让服务端把同一批文件扫两遍；现在 `composables/publishFlow.ts` 的 `previewPublish()` 直接带完整 `sidebar`（服务端自行解析归属前缀）调 `/api/publish/preview`，不适用场景由服务端 400 转 info。`applyPublishPreview()` 统一「栏目页写入 → 侧边栏合并/自动保存」：栏目页已写成功、侧边栏失败时只回 warning（否则重试必然撞旧 index hash），并先 `markDirty()` 保证底部保存入口可见。`ColumnView` 的同步流复用同一个 `applySidebarMerge()`。
- **栏目管理接 SSE**：`file-changed` / `config-changed` 防抖 800ms 重取 `/api/columns`（有缓存，很轻），外部新增文章、改中文名后文章数与栏目页状态不再陈旧。
- **栏目 → 内容管理「查看」**：`openContent(dir)` 把栏目目录带进 `store.contentDirFilter`，内容管理挂载时直接按该栏目筛选；从侧边菜单进入会由 `navigate('content')` 清空筛选，避免上次选择残留。
- 回归锁：`scripts/columns.test.ts` 覆盖 `scanColumnStats + applyColumnConfig` 与旧 `scanColumns` 结果一致、只有 index.md 的空栏目、`ContentManager.columnStats()` 的脏路径失效与 `invalidateColumnStats()`，以及中文名解析器的最长前缀/fallback。

### 4.12 媒体 / 站点配置 / 导航配置的读路径与前端约定

三块高频页面的性能与数据卫生约定（改动时别再退回旧写法）：

- **图片库逻辑只有一个来源**：`composables/useImageLibrary.ts` 承载上传（base64）/分类过滤/计数/删除/格式化，`MediaView`（整页）与 `ImageManagerModal`（弹窗）只保留模板差异。分类计数一次算出（`counts`），不要在每个 tab 里各 `filter` 一遍。
- **图片列表异步扫描**：`server/images.ts` 的 `listImages` 用 `fs.promises`（图库大时不阻塞事件循环）；`lookupImage` 一并返回 `stat`，`/api/images/raw` 与 `/images/*` 统一走 `sendImage()`，带 `Cache-Control: private, max-age=86400` + `ETag`/`Last-Modified`，命中 `If-None-Match` 返回 304。缩略图目前仍是原图（零依赖约束），不要去掉 lazy 加载。
- **页面标题反查走缓存 Map**：`lib/nav.ts` 的 `createPageLabelResolver(pages)` 按页面树身份缓存 `Map<route,title>`（WeakMap）。导航/侧边栏编辑器逐条目调用是 O(1)，**不要**再在渲染路径里对每个条目递归扫 `pages`。
- **侧边栏计数一次算**：`SidebarEditorView` 的 `sidebarCounts` computed 缓存每个前缀的页面数；模板每行只查表。已有条目也要补 `__uid`（`ensureUidsFor`，跟随 `selectedPrefix`），否则 vuedraggable 的 `item-key` 为 `undefined`。
- **`NavEditorView` 的 `nav` 必须跟随配置对象**：`放弃修改` 会 `loadAll()` 整体替换 `studio.config`，组件不重建；`nav` 用 `ref` + `watch(() => studio.config)` 重新取引用，不能把 setup 时的数组固化下来。
- **站点配置不在渲染期改配置**：页脚用 `footerValue()/onFooter()`（空对象不落盘）；社交链接用 `socialDraft` 草稿渲染（空行不写入 `themeConfig.socialLinks`，真正填写后才 `commitSocialDraft()`）。语言文案数据在 `lib/localePresets.ts`。

## 五、REST API 一览（全部定义在 server/index.ts，按注释分组）

| 分组 | 端点 | 说明 |
| --- | --- | --- |
| 项目 | GET /api/project | 项目信息 + injected/managed/canManage/attachMode 状态；未识别到项目时返回 setupRequired: true |
| 配置 | GET /api/config · POST preview · POST apply | baseHash 乐观锁贯穿；apply 响应含 mode；托管模式下 apply 忽略 inject 参数；**apply 写盘后同步冒烟构建**（响应 `smoke`，详见 4.1）；preview 响应 `themeSummary`、apply 响应 `theme`（主题文件同步结果，详见 4.8） |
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
| 栏目 | GET /api/columns · POST create/delete | 列表（含聚合栏目；走 `columnStats` 共享索引缓存，中文名按当前配置叠加，见 4.11）；新建可传 `parentDir` 建二级/三级栏目（最多 3 级；父目录须已存在，目录名单段，前后端共用 `shared/columnPath` 校验与拼接；栏目页写失败会回滚新目录）；删除仅允许空栏目 |
| 上传 | POST /api/upload | base64 → public/images/，重名加时间戳 |
| 图片管理 | GET /api/images · GET /api/images/raw · POST /api/images/delete | 画廊列表/缩略图（限制 public/ 内）/删除（删除前备份，路径校验复用 lookupImage） |
| 页面 | GET /api/pages | 文件树（含标题提取）供页面选择器 |
| 侧边栏 | POST /api/sidebar/generate | 返回 mergedItems 与实际写入前缀 `prefix`；子栏目会并入已有父级（如 `/tech/`），前端按 `prefix` 写入待保存配置走 diff 流 |
| 栏目发布 | POST /api/publish/check · preview · apply | 检查/preview 目标栏目页与逐级父栏目聚合页；preview 可传完整 `sidebar`（服务端解析前缀，保留未保存修改），前端已改为只调 preview（见 4.11），check 保留兼容；preview 返回多文件 `indexWrites` 与 `skipped`，apply 用 `indexBaseHashes` 多文件乐观锁，先备份再写，失败回滚；`columns[dir].autoList=false` 时跳过该栏目页 |
| 栏目同步 | POST /api/columns/sync/preview · apply | 扫描栏目直属 + 子栏目文章（父栏目按子栏目分组聚合），预览/补齐 `index.md` 列表与侧边栏；preview 返回 `indexWrites`/`skipped`/`autoList`/`hasListBlock`/`requiresMarker`/`groups`/`unchanged`，目标页已有内容但无标记时拒绝 apply，避免重复追加；apply 用多文件 `indexBaseHashes` 乐观锁并先备份 |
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
5. **App.vue**：外壳为自写 CSS（对齐 `vitepress-studio-admin.html` 原型，全局类在 `styles/admin.css`）。
   - **菜单**：menuGroups 按「概览/内容/站点/发布」分组（原型信息架构：导航+侧栏合并为「导航配置」，「主题管理」「功能扩展」排在其下方；首页官方配置并入「主题管理」的「首页配置」Tab；部署/备份/诊断为独立菜单；媒体资源为独立页），viewMap/viewMeta 注册视图（`post-editor` 不在菜单）。
   - **预览站点**：顶部「预览站点」按钮启动 dev 服务并轮询就绪后 `window.open` 新标签页，端口默认 5388。
   - **保存栏**：不做全局浮动保存栏。所有会改 `studio.config` 的页面（站点配置 / 导航配置 / 栏目管理 / 功能扩展，以及发布流程产生待保存侧栏配置的内容页/编辑页）在表单底部放 `<ConfigSaveBar>`，通过 store 的 `registerConfigActions` 复用 App.vue 的保存流程；主题管理的「首页配置」Tab 写的是 index.md，用 HomeConfigView 自己的保存栏，不叠加全局栏。若视图用了 `useMessage` 类能力，用 `createDiscreteApi`。
   - **跳转**：视图内跳转用 store 的 `navigate(key)`（activeMenu 已入 store）。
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
12. **栏目中文名的显示来源**：新建 / 行内改名只把 `label` 写进 `store.config`（待保存），`/api/columns` 读的是磁盘 `studio.config.json`，返回的 `label` 仍是 `null`。
    - **显示叠加**：`ColumnView` 必须用 `studio.config.columns` 叠加待保存映射；行内草稿也不能在读取时缓存空串，否则保存后输入框仍显示空名称。
    - **目录名规则**：新建栏目的目录名已改为必填（小写字母 / 数字 / 连字符，前后端双重校验，规则与拼接统一在 `shared/columnPath.ts`），不再自动生成 `column-YYYYMMDD-*` 目录。
    - **层级**：新建时可传 `parentDir` 建二级/三级栏目，上限为 `MAX_COLUMN_DEPTH = 3`（共享常量，前端下拉会隐藏已达上限的父级，服务端也拒绝第 4 级；已有更深目录仍可扫描/删除/同步，只是不能再向下新建）。服务端必须先校验父目录真实存在（`FileManager.create` 是 recursive 的，typo 会静默建出一条目录链），重复判断用完整 `dir`（`tech/guide` 与 `guide` 互不冲突）。
    - **创建后拉保存**：创建成功后前端直接拉起保存确认（`requestConfigSave()`）：中文名是配置写入，必须走 diff 预览；不这样做用户容易把「目录已创建」当成「名称已保存」，刷新后配置里还没有这条映射，名称就空了。
    - **下拉一致性**：上级栏目下拉与「新增文章 → 所属栏目」共用 `lib/columns.ts` 的层级选项（全角缩进 / 组头），与栏目管理表格、侧边栏列表保持同一套父子观感。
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
23. **`PageSelectorModal` 的 `select` 事件已经返回完整链接**（站内 `/xxx`，外链 / `mailto:` / `tel:` 原样）：调用方直接写入即可，**不得再补 `'/'`**，否则在「自定义网址」页签填 `https://example.com` 会被写成 `/https://example.com` 死链。历史上 HomeBlocks / Pricing / HomeConfig 都踩过这个坑，已统一改为原样赋值。
24. **`.vitepress/theme/` 目录悬空 = 整站构建炸**：vitepress 只要发现该目录存在就用它当主题根并解析 `@theme/index`，目录里没有 index 入口直接报错。所以 Studio 生成主题文件时入口与子文件必须同批落盘，清空主题时目录空了必须 rmdir（`themeDirCreated` + `scripts/theme.test.ts` 回归锁）；robocopy 复制靶子时 `/XD dist` 会误伤 `node_modules/vitepress/dist`，补拷或改用更精确的排除。
25. **「这个功能算不算启用」只允许有一处定义**：历史上 `shared/features.ts` 的 `isFeatureEnabled`、`FeaturesView` 的 `featureOn`、`theme.ts` 的 `hasThemeContent` / `planThemeFiles` / `pricingHasContent` 各写一套，广告条目为空、价格方案无套餐时三处结论不一致，表现为「开关开着显示未启用」或「保存成功但没渲染」。现在统一走 `resolveFeatureState(config,id)` 的 `{ on, effective }`。
    - **前端**：`on` 给开关/状态点，`effective` 给生成与真实生效。新增功能时**不要**在视图或生成器里另写 `=== true` 判断（`features.test.ts` 有 `on`/`effective` 回来锁，`theme.test.ts` 有「无内容不生成布局」的锁）。
    - **构建期**：托管运行时由 `RUNTIME_SWITCH_PATHS` 内联出 `__featureOn(f,id)`，生成的 JS 里不要再出现 `f.llms.enabled` / `f.sitemap.enabled` / `f.robots.enabled` 这类原始读取（`managed.test.ts` 有断言 + 「v5 旧包装判为需刷新」锁）。
26. **功能扩展的面板必须走注册表**：早期详情面板是模板里的 `<div v-show="activeId === 'x'">`，新增 `FeatureId` 时漏掉面板/图标，tsc 与 vite 都不报错，只会「点进去一片空白」；而且 v-show 会把所有编辑器一起实例化。现在 `PANEL_COMPONENTS: Record<FeatureId, Component>` + 单个 `<component :is>`：漏接面板直接编译失败，切换只挂载当前面板。主控件由 `FeatureMeta.master` 驱动，别再写 id 硬编码的 `v-if` 列表；`scripts/features.test.ts` 仍扫源码兜住「注解被退化成 `Record<string, Component>`」「面板文件被删」。
27. **`<style scoped>` 不跨越组件边界**：把内联面板拆成 `components/features/*.vue` 后，原来写在 `FeaturesView.vue` 里的 `.setting-row` / `.pre-enable` / `.logo-tile` 等类作用不到子组件内部（scoped 只给本组件模板加 `data-v-*`，子组件根节点才有父级 scope）。面板内容类样式因此集中到 `styles/features.css`（由 FeaturesView 引入，随其异步 chunk 加载）；留在 scoped 里的只有左栏目录、详情头、保存条。别把 `:deep()` 写进全局 CSS 文件——那里没有 scoped 编译，`:deep()` 不会生效。
28. **栏目统计只允许一套扫描 + 一个失效入口**：`/api/columns` 曾每次为 1000 篇文档重复 `matter()` 解析（实测 ~116ms，且切换菜单就重扫）。现在目录结构走 `scanColumnStats` 轻量遍历、文章数复用 `PostIndex`（见 4.11）；任何文件变动必须在 `markPostPathChanged()` / `invalidateColumnStats()` 里失效，绕过它们直接写盘会让「文章数 / 是否有栏目页」停在旧值。新增栏目相关写入路径时，先问「有没有通知内容索引」。同理，发布流不要再拆成 `check + preview` 两次请求重复扫描。

29. **包装运行时的模块级 `var` 早于 `export default` 执行**：`buildWrapperContent` 把 `FEATURES_RUNTIME` 拼在 `export default __applyStudioFeatures(...)` **之后**，而配置在模块求值到那行时就会执行 `__studioFeatures`。函数声明会提升、`var` 的赋值不会——凡是在「配置加载期」就要用的常量（取色表、开关表），必须在**函数体内**求值；写成模块级 `var` 会拿到 `undefined`，而且只有真实 `vitepress build` 才炸（单测把函数抽出来跑发现不了，P2 就踩过 `undefined.llms`）。`managed.test.ts` 有锁：开关表必须出现在 `__featureOn` 函数体内，且不得出现 `var __FEATURE_SWITCHES =`。

30. **VitePress 默认不启用脚注语法**：Markdown 里的 `[^1]: 第一个脚注定义。` 会被 markdown-it 当成「链接引用定义」，正文里的 `[^1]` 变成指向 `./第一个脚注定义。` 的相对链接，`vitepress build` 报 dead link。Vditor 默认模板含这段脚注示例，原样粘贴进文章会直接让整站构建失败；配置保存时的冒烟构建会把这个错误暴露出来（不是配置写坏）。要保留示例就放进代码块。

31. **Windows PowerShell 的 `Invoke-RestMethod` 不是 UTF-8 安全通道**：用它 POST 含中文的 JSON（如 `studio.config.json`）时，Windows PowerShell 5.1 会按本地代码页编码请求体，落盘后中文全部变成 `?`，并连带生成 `theme/studio/theme-data.mjs` 的乱码。这不是 Studio 的写入 bug（前端 `fetch` 与 Node `fs` 都是 UTF-8）。手工冒烟请用浏览器 UI、`curl.exe` 或 Node `fetch`；若不慎覆盖，从 `.vitepress/.studio/backup/` 里恢复同名文件（`studio.config.json` 与 `theme-data.mjs`），再重新构建。

## 八、已知限制与后置项（按项目约定，非 bug）

- 多项目管理、项目新建向导、首页自定义区块搭建器：按项目约定后置。
- Markdown 编辑器：以可靠编辑保存为目标，未做 VitePress 专属语法补全。
- 侧边栏自动生成：已有分组按**目录前缀**归组（不再依赖 `text`，中文栏目名与英文目录名能对上）；**新**目录产生的新分组先用目录名，`columns` 里有该目录的中文名就换上 —— 判「是不是新分组」与合并同一口径（`mergesIntoByDir`，按目录归属，不再按文字各判一套）：会并进已有组就不改名（合并后沿用已有组文案），中文名已被别的分组占走也不改（否则改出第二个同名组，文字兜底会并错）。没播种过 `columns` 的新目录去栏目管理补映射（迁移时已有的嵌套栏目会由 `seedColumns` 自动播种，见 4.7）。栏目首页 `index.md` 不进侧边栏（与子目录里跳过 `index.md` 的规则一致；已有侧边栏里的栏目首页靠只增不删保留）。
- 子栏目发布/同步/自动生成的**侧边栏归属**：`resolveSidebarPrefix` 优先选已有父级键（`tech/guide` → `/tech/`，有更具体的 `/tech/guide/` 才用它），避免新建平铺键把原分组侧边栏顶掉；`buildColumnSidebar` 在并入父级时包成「子栏目中文名」分组，合并时由同目录已有分组吸收，不会裂出重复组。没有父级键时才回退到栏目自己的 `/dir/`。
- **同步本栏目**（`ColumnView` → `/api/columns/sync/*`）：用于用户在文件系统里新增 Markdown、但没走发布流程的情况。preview 扫描栏目直属文章和后代文章：叶子栏目保持平铺；父栏目按直接子栏目分组，摘要取文章 `frontmatter.description`，返回 `groups`/`descendantArticles`。已有栏目页但没有列表标记时返回 `requiresMarker`，apply 直接拒绝写入目标页（不会向手写列表追加，避免重复）；需要用户先在列表前后插入 `studio:article-list` 标记。apply 带多文件 `indexBaseHashes` 乐观锁、写前统一备份，只改列表标记区块，区块外内容不动。侧边栏走配置保存流：托管/注入态直接落盘，free 态进底部「保存」。父栏目没有直属文章但子栏目有文章时也可同步；完全空栏目禁用。
- **发布/同步的父栏目聚合**：子文章发布时，`planColumnIndexWrites` 会从目标栏目逐级向上规划父栏目页，只更新**已存在且含完整标记**的父页；缺失的父页不会自动创建，无标记的父页安全跳过。`columns[dir].autoList=false`（栏目管理中的「自动列表」开关）只跳过该栏目自己的 `index.md`，已启用的父栏目仍会聚合它的文章。preview 返回多文件 `indexWrites` + `skipped`，apply 先校验所有 `indexBaseHashes` 再统一备份/写入，中途失败回滚。同步不会替子栏目创建/更新各自的 `index.md`，子栏目仍可单独发布或同步。
- 草稿标记只写 `draft: true` frontmatter，VitePress 原生不消费该字段（构建过滤需用户在 config 自行处理）。
- 导入导出仅覆盖 studio 管理的白名单字段（title/description/lang/base/themeConfig）。
- 栏目下拉（列表筛选 + 新增文章）统一用 `lib/columns.ts`：目录直接含任意 md 文件即「文章栏目」（覆盖仅有文章的 api/ 和仅有栏目页的空栏目）。
- 链接修正（files.ts fixLinksAfterMove）：相对路径（`./xxx`）精确修正；站点绝对路径（`/xxx`，含栏目页文章列表）按路由重写；目录移动时两者都按目录前缀/范围修正。文件与同名目录并存时放弃绝对路径改写（避免歧义），靠失效链接检测兜底。
- 发布 npm 包（files/bin 字段已就绪）：尚未做 npm publish 与版本管理。
