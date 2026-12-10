# 配置覆盖清单（VitePress 1.6.4）

> 基线：VitePress **1.6.4**。不包含 2.0 alpha 专属配置。
> 原则：`studio.config.json` 只保存可序列化配置；函数、正则、构建钩子保留在 `config.mts`。

## 已可视化

### 站点级（studio.config.json）

| 配置 | 说明 |
| --- | --- |
| `title` / `description` / `lang` / `base` | 基础信息 |
| `siteUrl` | 站点完整地址（`https://example.com`），只用于把分享图片/链接拼成绝对地址，不进 VitePress 配置 |
| `titleTemplate` | 字符串或 `false`（禁用后缀） |
| `head` | 按「目的」分卡的表单：站点图标 / 分享卡片（OG + Twitter）/ 站长验证 / 统计与脚本 / 结构化数据 JSON-LD（独立槽位，校验不通过不写回）/ 其他标签；JSON 源码降级为折叠的「高级模式」 |
| `cleanUrls` | 去掉 URL 末尾 `.html` |
| `ignoreDeadLinks` | 严格 / 全部忽略 / localhost / 自定义字符串列表 |
| `appearance` | 跟随系统、默认深色、强制深色、强制跟随系统、关闭 |
| `lastUpdated` | 顶层开关；文案写入 `themeConfig.lastUpdated.text` |
| `themeConfig.logo` | 字符串或浅色/深色对象 + `alt` |
| `themeConfig.siteTitle` | 导航标题文字，或 `false` 隐藏 |
| `themeConfig.nav` | 文本 / 链接 / `activeMatch` / `target` / `rel` / `noIcon`，支持下拉 |
| `themeConfig.sidebar` | 条目 / 分组 / 折叠；`base` / `docFooterText` / `rel` / `target` |
| `themeConfig.aside` | 右侧 / 隐藏 / 左侧 |
| `themeConfig.outline` | 默认 / 单级 / 区间 / `deep`；label 由语言预设维护 |
| `themeConfig.externalLinkIcon` | 正文外链图标开关 |
| `themeConfig.footer` | message / copyright |
| `themeConfig.editLink` | 开关 + `pattern` |
| `themeConfig.socialLinks` | 预置图标 / 自定义 SVG / `ariaLabel` |
| `themeConfig.search` | 本地搜索或 Algolia（`options.appId/apiKey/indexName`） |
| `themeConfig.docFooter` / 主题文案 | 按 `lang` 自动写入，用户无需手填 |
| `themeConfig.carbonAds` | VitePress 原生广告位：`code` / `placement`（在「站点配置 → 官方广告」）；`format` 本机 1.6.4 不消费，UI 置灰说明 |

> **`head` 与 VitePress 自动生成的标签（重要）**
> `<title>`、`meta description`、`viewport`、`charset`、`generator` 由 VitePress 依据 config 自动产出，**不要写进 `head`**：
> `meta description` 在 SSR 阶段虽能顶掉默认值，但客户端 hydration 后会被改回 `siteData.description`
> （`node_modules/vitepress/dist/client/app/composables/head.js`），等于白写；`link`/`script` 不参与 `mergeHead` 去重，重复添加会产生多条标签且只有第一条生效。
> Head 编辑器会检测这类重复项并在顶部提示一键移除。
> 反过来，`og:*` / `twitter:*` VitePress **完全不生成**，社交分享预览必须自己配（对应「分享卡片」卡片区）。

### 首页（index.md frontmatter）

| 配置 | 说明 |
| --- | --- |
| `hero.name/text/tagline` | 主视觉文字 |
| `hero.image` | 字符串或浅色/深色对象 + `alt` |
| `hero.actions` | `theme` / `text` / `link` / `target` / `rel` |
| `features[].icon` | 文本 / 图片对象 / 浅色深色对象 / `width` / `height` / `wrap` / `alt` |
| `features[].title/details/link/linkText` | 特性卡片字段 |

### 页面 frontmatter

| 配置 | 说明 |
| --- | --- |
| `title` / `titleTemplate` / `description` | 页面 SEO 与标题 |
| `layout` | `doc` / `page` / `false` / 自定义布局 |
| `outline` | 跟随站点 / 关闭 / 单级 / 区间 / `deep` |
| `navbar` / `sidebar` / `aside` / `editLink` / `footer` / `lastUpdated` / `search` | 页面级显示开关 |
| `pageClass` | 页面根元素附加 class |
| `draft` | 草稿状态 |
| 自定义字段 | 其他任意 frontmatter，支持 JSON 值 |

## 功能扩展（`features` / `theme`，Studio 私有键）

Studio 在 VitePress 原生之外提供的功能集中在「功能扩展」页，数据写 `studio.config.json` 顶层 `features` 与 `theme`（都不是 VitePress 合法顶层键，仅 Studio 消费）：

| 键 | 说明 |
| --- | --- |
| `features.homeBlocks` | 首页区块：`cta` / `cards` / `gallery`（每类固定 1 组），生成态主题渲染进 `#home-features-after` |
| `features.pricing` | 价格方案：`enabled` + `title` / `description` + `plans[{name,icon,description,price,priceSuffix,note,buttonText,buttonLink,recommended,recommendedText,features[{text,included}]}]`，生成态主题渲染进首页 |
| `features.footer` | 富页脚：`enabled` + `logo` / `copyright` / `icp` / `policeCode` / `links`，渲染进 `#layout-bottom` 并隐藏原生页脚；仅首页 layout 显示 |
| `features.ads` | 自定义广告卡片：`enabled` + `items[{image,link}]`（`title/description` 为历史字段），生成态主题渲染进 `#aside-ads-before`，与 Carbon Ads 并存；custom 态不可用 |
| `features.llms` / `seo` / `sitemap` / `robots` | 构建增强：由托管包装内嵌运行时实现，仅托管模式生效（`llms.txt` / canonical+og+自动摘要 / sitemap / robots.txt）；另无条件输出站点级派生标签 `og:type` `og:site_name` `og:locale` `theme-color`（明暗两条），`llms` 开启时补 `<link rel="describedby" href="/llms.txt">` |
| `theme.preset` / `brand` / `compose` | 主题外观：预设、品牌主色、custom 态融合模式；**不再包含页脚/区块/价格方案/广告** |

> 页面内容扩展（`homeBlocks` / `pricing` / `footer` / `ads`）由**生成的客户端主题文件**承载，与托管模式无关（custom 主题需启用融合模式）；构建增强由**托管运行时**承载。两类的载体不同，但统一在「功能扩展」页管理。

## 遮蔽与接管（`config.mts` 里的字面量键）

`studio.config.json` 通过 `...studioConfig` 展开合并时，**写在展开之后的字面量键会整体盖住 Studio 的值**。这类键由 `detectProject` 扫出为 `info.shadowedKeys`，概览页警告条可一键「接管」（见 ARCHITECTURE.md 4.5）。

- **可接管**：`STUDIO_CONFIG_KEYS ∩ STUDIO_MANAGED_KEYS`——即上表「站点级」里 Studio 真正管理的那些（`title` / `description` / `lang` / `base` / `themeConfig` / `head` / `cleanUrls` 等）。
- **不可接管**：`locales` 等只在 `STUDIO_CONFIG_KEYS` 里、不归 Studio 管的键——传进 `/api/shadow/apply` 会 400。
- **报为 `manual` 不删**：值无法 JSON 序列化（函数、正则、类实例）的键，接管只会丢代码，因此原样保留并提示用户手工处理。
- **合并语义（站点当前生效值优先）**：托管包装是 `{ ...studioConfig, ...userConfig }`、注入是 `...studioConfig` 展开在前，两种模式下 `config.mts` 的字面量键都胜出——所以 `config.mts` 里那个值才是**生效值**，`studio.config.json` 同名的旧值一直被遮蔽、从未生效。接管只是「把字段搬进 Studio」，必须是站点表现零变化的搬运动作，因此 `planShadowAdopt` 一律把**生效值**写进 `studio.config.json`；Studio 侧那个从未生效的旧值若与它不同，preview 会返回 `valueChanges`（studio → live）在弹窗里黄条提示它去哪了。

## 暂未可视化

这些项要么使用频率低，要么必须保留在 `config.mts`：

- `themeConfig.docFooter.prev/next` 自定义文案（当前由语言预设自动维护）
- `themeConfig.i18nRouting` / `langMenuLabel` / `skipToContentLabel`
- `themeConfig.notFound` 自定义文案
- 多语言 `locales` 与多侧栏 `{ items, base }` 对象形式
- 本地搜索的 `miniSearch` / `detailedView` 等高级 options
- `markdown`、`vite`、`vue`、`buildEnd`、`postRender`、`transformHead/Html/PageData`
- `editLink.pattern` 函数形式
- `ignoreDeadLinks` 的正则/函数形式
- `srcDir` / `outDir` / `cacheDir`（会破坏 Studio 的项目识别与路径解析）

## 新增配置时的同步点

1. `src/shared/types.ts`：增加类型（前后端唯一真相源）。
2. `src/server/index.ts`：把新的顶层键加入 `isValidConfig` 白名单与结构校验。
3. `src/server/project.ts`：把新的顶层键加入 `STUDIO_MANAGED_KEYS`，用于提示 `config.mts` 遮蔽并决定哪些键可以一键接管（同时检查 `src/server/adopt.ts` 的 `ADOPTABLE_KEYS` 覆盖关系）。
4. 对应视图/组件：写入 `studio.config` 或页面 frontmatter，并调用 `markDirty()`。
5. **新增「功能扩展」项**：在 `src/shared/features.ts` 的 `FEATURE_GROUPS` 登记（分组/文案/载体 + `key`/`icon`/`summary`，左栏导航与详情头靠它们渲染）→ 在 `isFeatureEnabled` 补启用判据（FeaturesView 状态点与保存前预检自动生效）→ `src/shared/types.ts` 的 `StudioFeatures` 加字段 → `src/server/studioConfig.ts` 的 `isValidFeatures` 加结构校验 → `src/client/src/views/FeaturesView.vue` 补一个 `v-show` 详情面板（未启用时只给「启用后可配置」说明）；若由生成态主题承载，还要改 `src/server/theme.ts` 的 `buildThemeDataContent` / `planThemeFiles`。最后在 `scripts/features.test.ts` 补一条判据断言。
6. 执行 `npm run build`，再用 `node bin/vp-studio.mjs --cwd ..\demo-docs --no-open` 做冒烟验证。
