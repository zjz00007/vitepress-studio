/**
 * 主题管理单测：色阶派生 / theme 校验 / 文件规划状态机 / 同步落盘与清理。
 *
 * 重点回归锁：
 * ① brand-1 必须对背景达 WCAG AA（配色可读性的底线）；
 * ② theme/ 目录只要存在（哪怕空）@theme/index 就解析失败炸构建 ——
 *    sync 清空主题后必须把 Studio 创建的目录一并 rmdir；
 * ③ 用户覆盖 Studio 入口后（转 custom），同步绝不删用户文件。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { contrastRatio, deriveBrandScale, buildPaletteCss, hexToHsl, hslToHex } from '../src/shared/colorScale.js'
import { isValidTheme, isValidFeatures } from '../src/server/studioConfig.js'
import {
  canComposeTheme,
  detectThemeState,
  planThemeFiles,
  syncThemeFiles,
  cleanupThemeFiles,
  readThemeManifest,
  THEME_MARKER
} from '../src/server/theme.js'
import { BackupManager } from '../src/server/backup.js'
import type { StudioConfig } from '../src/shared/types.js'

let passed = 0
function ok(name: string, fn: () => void): void {
  try {
    fn()
    passed++
    console.log(`  ok ${name}`)
  } catch (e) {
    console.error(`  FAIL ${name}`)
    throw e
  }
}

// ---------- 纯函数：色阶派生 ----------

ok('hexToHsl/hslToHex 往返稳定', () => {
  for (const hex of ['#0052d9', '#3ac37f', '#fbbf24', '#000000', '#ffffff']) {
    const back = hslToHex(hexToHsl(hex)!)
    assert.ok(contrastRatio(back, hex) < 1.06, `${hex} → ${back} 偏差过大`)
  }
})

ok('deriveBrandScale：brand-1 对背景达 WCAG AA', () => {
  const scale = deriveBrandScale({ light: '#7dd3fc', dark: '#0284c7' })
  assert.ok(contrastRatio(scale.light['--vp-c-brand-1'], '#ffffff') >= 4.5, '浅色模式 brand-1 对白底不足 4.5')
  assert.ok(contrastRatio(scale.dark['--vp-c-brand-1'], '#1e1e1e') >= 4.5, '深色模式 brand-1 对深底不足 4.5')
  assert.equal(scale.light['--vp-c-brand-3'].toLowerCase(), '#7dd3fc')
})

ok('deriveBrandScale：非法输入回退默认蓝', () => {
  const scale = deriveBrandScale({ light: 'oops', dark: '' })
  assert.ok(scale.light['--vp-c-brand-1'].startsWith('#'))
})

ok('buildPaletteCss：无内容返回空串', () => {
  assert.equal(buildPaletteCss(undefined), '')
  assert.equal(buildPaletteCss({ preset: 'default' }), '')
})

ok('buildPaletteCss：预设产出 :root/.dark 与 brand token', () => {
  const css = buildPaletteCss({ preset: 'ocean' })
  assert.ok(css.includes(':root {'), '缺少 :root 块')
  assert.ok(css.includes('.dark {'), '缺少 .dark 块')
  assert.ok(css.includes('--vp-c-brand-1:'), '缺少 brand-1')
  assert.ok(css.includes('--vp-home-hero-name-background'), 'ocean 预设应带 hero 渐变')
})

ok('buildPaletteCss：hideNativeFooter 隐藏原生页脚', () => {
  const css = buildPaletteCss({ preset: 'ocean' }, { hideNativeFooter: true })
  assert.ok(css.includes('.VPFooter {') && css.includes('display: none;'))
})

ok('buildPaletteCss：手动 brand 覆盖预设', () => {
  const css = buildPaletteCss({ preset: 'ocean', brand: { light: '#123456', dark: '#654321' } })
  assert.ok(css.includes('#123456'), 'brand-3 应为手动 light 色')
})

// ---------- isValidTheme（仅主题外观） ----------

ok('isValidTheme：合法结构通过', () => {
  assert.ok(isValidTheme({}))
  assert.ok(isValidTheme({ preset: 'ocean', brand: { light: '#0284c7', dark: '#38bdf8' } }))
  assert.ok(isValidTheme({ compose: true }))
  assert.ok(isValidTheme({ compose: false, preset: 'ocean' }))
  assert.ok(isValidTheme({ customCss: '.vp-doc h1 { font-size: 40px; }' }))
})

ok('isValidTheme：非外观字段与非法结构拒绝', () => {
  assert.ok(!isValidTheme('x'))
  assert.ok(!isValidTheme({ unknown: 1 }))
  assert.ok(!isValidTheme({ preset: 'nope' }))
  assert.ok(!isValidTheme({ brand: { light: 'red' } }))
  assert.ok(!isValidTheme({ compose: 'yes' }))
  // footer / homeBlocks / pricing / ads 已迁到 features，不再属于 theme
  assert.ok(!isValidTheme({ footer: { enabled: true } }))
  assert.ok(!isValidTheme({ homeBlocks: [] }))
  assert.ok(!isValidTheme({ pricing: {} }))
  assert.ok(!isValidTheme({ ads: {} }))
  assert.ok(!isValidTheme({ customCss: 1 }))
  assert.ok(!isValidTheme({ customCss: ['.x{}'] }))
})

// ---------- isValidFeatures（页面内容扩展 + 构建增强） ----------

ok('isValidFeatures：合法结构通过', () => {
  assert.ok(isValidFeatures({}))
  assert.ok(isValidFeatures({
    footer: { enabled: true, logo: '/images/logo.png', copyright: '© x', icp: '陕ICP备x', policeCode: '陕公网安备 61040402000129 号', links: [{ text: 'a', link: '/a' }] },
    homeBlocks: [
      { type: 'cta', title: 't', primaryText: 'p', primaryLink: '/p' },
      { type: 'cards', items: [{ title: 'c', link: '/c', __uid: 'x' }] },
      { type: 'gallery', items: [{ image: '/i.png' }] }
    ],
    pricing: {
      enabled: true,
      title: '价格方案',
      description: '按需选购',
      plans: [
        {
          name: '专业版',
          icon: '🔥',
          description: '适用于中型业务',
          price: '¥ 199',
          priceSuffix: '/ 月',
          note: '按年付 ¥ 1990',
          buttonText: '订阅专业版',
          buttonLink: '/contact',
          recommended: true,
          recommendedText: '推荐',
          features: [{ text: '500 万 Token / 月', included: true }, { text: '空间 API', included: false }]
        }
      ]
    },
    ads: { enabled: true, items: [{ title: '赞助商', image: '/images/a.png', link: 'https://x', description: 'd', __uid: 'u' }] },
    llms: { enabled: true, intro: 'x' },
    seo: { perPageMeta: true, autoDescription: false },
    sitemap: { enabled: true, lastmodFromFile: true },
    robots: { enabled: true, autoSitemap: true, content: 'User-agent: *' },
    homeOrder: ['pricing', 'cta', 'cards', 'gallery']
  }))
})

ok('isValidFeatures：非法结构拒绝', () => {
  assert.ok(!isValidFeatures('x'))
  assert.ok(!isValidFeatures({ unknown: 1 }))
  assert.ok(!isValidFeatures({ footer: { enabled: 'yes' } }))
  // 只填文字、不填链接是合法的（页脚渲染为纯文本）；没有 text 才非法
  assert.ok(isValidFeatures({ footer: { links: [{ text: '仅文字' }] } }))
  assert.ok(isValidFeatures({ footer: { links: [{ text: '仅文字', link: '' }] } }))
  assert.ok(!isValidFeatures({ footer: { links: [{ link: '/a' }] } }))
  assert.ok(!isValidFeatures({ footer: { links: [{ text: 1 }] } }))
  assert.ok(!isValidFeatures({ homeBlocks: [{ type: 'weird' }] }))
  assert.ok(!isValidFeatures({ homeBlocks: [{ type: 'cta' }] }))
  assert.ok(!isValidFeatures({ homeBlocks: [{ type: 'cards', items: 'x' }] }))
  assert.ok(!isValidFeatures({ pricing: { enabled: 'yes' } }))
  assert.ok(!isValidFeatures({ pricing: { plans: {} } }))
  assert.ok(!isValidFeatures({ pricing: { plans: [{ name: 1 }] } }))
  assert.ok(!isValidFeatures({ pricing: { plans: [{ name: 'x', recommended: 'yes' }] } }))
  assert.ok(!isValidFeatures({ pricing: { plans: [{ name: 'x', features: [{ text: 1 }] }] } }))
  assert.ok(!isValidFeatures({ pricing: { plans: [{ name: 'x', unknown: 1 }] } }))
  // title 已不是必填（UI 只留图片与链接），只给图片同样合法
  assert.ok(isValidFeatures({ ads: { enabled: true, items: [{ title: '赞助商', image: '/images/a.png', link: 'https://x', description: 'd', __uid: 'u' }] } }))
  assert.ok(isValidFeatures({ ads: { items: [{ image: '/a.png' }] } }))
  assert.ok(isValidFeatures({ ads: { items: [{ link: 'https://x' }] } }))
  assert.ok(!isValidFeatures({ ads: 'x' }))
  assert.ok(!isValidFeatures({ ads: { enabled: 'yes' } }))
  assert.ok(!isValidFeatures({ ads: { items: {} } }))
  assert.ok(!isValidFeatures({ ads: { items: [{ image: 1 }] } }))
  assert.ok(!isValidFeatures({ ads: { items: [{ title: 't', link: 1 }] } }))
  assert.ok(!isValidFeatures({ llms: { enabled: 'yes' } }))
  assert.ok(!isValidFeatures({ seo: { perPageMeta: 'yes' } }))
  assert.ok(!isValidFeatures({ sitemap: { enabled: 1 } }))
  // 首页版式顺序：只接受已知 id、无重复、最多四项
  assert.ok(!isValidFeatures({ homeOrder: 'cta' }))
  assert.ok(!isValidFeatures({ homeOrder: ['cta', 'cta'] }))
  assert.ok(!isValidFeatures({ homeOrder: ['nope'] }))
  assert.ok(!isValidFeatures({ homeOrder: [1] }))
  assert.ok(!isValidFeatures({ homeOrder: ['cta', 'cards', 'gallery', 'pricing', 'cta'] }))
})

ok('isValidFeatures：拒绝内联 base64 大图（配置只存路径）', () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(5000)
  // 任何位置的大图都拒绝：它会进 diff / 20 份备份 / SSE
  assert.ok(!isValidFeatures({ ads: { items: [{ image: big }] } }))
  assert.ok(!isValidFeatures({ footer: { logo: big } }))
  assert.ok(!isValidFeatures({ homeBlocks: [{ type: 'gallery', items: [{ image: big }] }] }))
  // 4KB 以下的小图标放行（兼容历史数据）
  const small = 'data:image/png;base64,' + 'A'.repeat(200)
  assert.ok(isValidFeatures({ ads: { items: [{ image: small }] } }))
})

// ---------- 文件规划状态机（临时目录） ----------

function mkTmp(): { root: string; vpDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-theme-test-'))
  const vpDir = path.join(root, '.vitepress')
  fs.mkdirSync(vpDir, { recursive: true })
  return { root, vpDir }
}

function rmTmp(root: string): void {
  fs.rmSync(root, { recursive: true, force: true })
}

const fullTheme: StudioConfig = {
  theme: {
    preset: 'ocean'
  },
  features: {
    footer: { enabled: true, copyright: '© 2026 测试', icp: '陕ICP备123号', policeCode: '61040402000129' },
    homeBlocks: [{ type: 'cta', title: '开始使用', primaryText: '立即咨询', primaryLink: '/contact' }],
    pricing: {
      enabled: true,
      title: '按需选购',
      description: '每个空间独立计费',
      plans: [
        { name: '专业版', price: '¥ 199', priceSuffix: '/ 月', buttonText: '订阅', buttonLink: '/contact', recommended: true, features: [{ text: '500 万 Token / 月' }, { text: '空间 API', included: false }] }
      ]
    }
  }
}

ok('planThemeFiles：free 态完整主题 → 入口+布局+数据+样式', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, fullTheme)
    const keys = [...plan.files.keys()]
    assert.ok(keys.includes('theme/index.mts'))
    assert.ok(keys.includes('theme/studio/StudioLayout.vue'))
    assert.ok(keys.includes('theme/studio/StudioHome.vue'))
    assert.ok(keys.includes('theme/studio/HomeBlock.vue'))
    assert.ok(keys.includes('theme/studio/StudioPricing.vue'))
    assert.ok(keys.includes('theme/studio/StudioFooter.vue'))
    assert.ok(keys.includes('theme/studio/theme-data.mjs'))
    assert.ok(keys.includes('theme/studio/palette.css'))
    assert.ok(keys.includes('theme/studio/studio.css'))
    assert.equal(plan.injectCss, null)
    assert.ok(plan.files.get('theme/index.mts')!.includes(THEME_MARKER))
    assert.ok(plan.files.get('theme/index.mts')!.includes("import './studio/palette.css'"))
    assert.ok(plan.files.get('theme/studio/theme-data.mjs')!.includes('陕ICP备123号'))
    assert.ok(plan.files.get('theme/studio/theme-data.mjs')!.includes('按需选购'), '价格方案应写入主题数据')
    const footerVue = plan.files.get('theme/studio/StudioFooter.vue')!
    assert.ok(footerVue.includes('https://www.sssi.cn/images/beian.png'), '公安备案官方图标缺失')
    assert.ok(footerVue.includes('{{ footer.policeCode }}'), '应原样输出用户填写的完整备案文字')
    assert.ok(footerVue.includes('https://beian.mps.gov.cn/'), '公安备案官网链接缺失')
  } finally { rmTmp(root) }
})

ok('富页脚链接：只填文字也保留，无链接渲染为纯文本', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, {
      features: {
        footer: {
          enabled: true,
          links: [
            { text: '关于我们', link: '/about' },
            { text: '友情链接' },
            { text: '', link: '/x' }
          ]
        }
      }
    })
    const data = plan.files.get('theme/studio/theme-data.mjs')!
    const footerVue = plan.files.get('theme/studio/StudioFooter.vue')!
    const css = plan.files.get('theme/studio/studio.css')!
    assert.ok(data.includes('关于我们'), '正常链接应写入主题数据')
    assert.ok(data.includes('友情链接'), '只填文字的链接不能被过滤掉')
    assert.ok(!data.includes('"link": "/x"'), '没有文字的条目应被丢弃')
    assert.ok(footerVue.includes('v-else class="studio-footer-link-text"'), '无链接时应渲染纯文本而不是空 <a>')
    assert.ok(css.includes('.studio-footer-link-text'), '纯文本链接需要与链接同款样式')
  } finally { rmTmp(root) }
})

ok('生成样式：首页区块与页脚共用官方 1152 内容列，页脚仅首页显示', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, fullTheme)
    const css = plan.files.get('theme/studio/studio.css')!
    const layout = plan.files.get('theme/studio/StudioLayout.vue')!
    const blocks = plan.files.get('theme/studio/HomeBlock.vue')!
    assert.ok(css.includes('.studio-home-sections { padding: 0 24px; }'), '外层留白应走官方 24/48/64 断点')
    assert.ok(css.includes('@media (min-width: 640px) { .studio-home-sections { padding: 0 48px; } }'))
    assert.ok(css.includes('@media (min-width: 960px) { .studio-home-sections { padding: 0 64px; } }'))
    assert.ok(css.includes('.studio-home-sections-inner { max-width: 1152px; margin: 0 auto; }'), '内层须与官方 hero/features 同宽')
    assert.ok(css.includes('.studio-footer-inner {'), '缺少页脚内容列')
    const footerRule = css.slice(css.indexOf('.studio-footer-inner {'), css.indexOf('.studio-footer-logo'))
    assert.ok(footerRule.includes('max-width: 1152px'), '页脚应与内容区同宽，而非旧的 1280px')
    assert.ok(layout.includes("frontmatter.layout === 'home'"), '富页脚不应出现在文档页')
    assert.ok(blocks.includes('class="studio-block"'), '单个区块应带统一的外层区块类')
    assert.ok(blocks.includes("'studio-cards-grid--' + gridCols(block.items)"), '卡片列数应随条目数变化')
    assert.ok(blocks.includes('studio-card-index'), '卡片应带两位序号（01/02…）')
    assert.ok(blocks.includes('padIndex(ci)'), '序号应由 padIndex 补零生成')
    assert.ok(blocks.includes('studio-gallery-caption'), '图片墙说明浮层缺失')
    // 价格方案：独立组件，推荐档高亮 + 权益包含/未包含
    const pricingVue = plan.files.get('theme/studio/StudioPricing.vue')!
    const pricingCss = css.slice(css.indexOf('.studio-pricing {'), css.indexOf('/* ---------- Studio 富页脚 ---------- */'))
    assert.ok(layout.includes('<StudioHome :order="themeData.homeOrder" :blocks="themeData.homeBlocks" :pricing="themeData.pricing" />'), '布局应通过 StudioHome 按顺序渲染首页区块')
    assert.ok(pricingVue.includes('studio-plan--recommended'), '推荐档应有高亮样式')
    assert.ok(pricingVue.includes("item.included === false ? '−' : '✓'"), '权益项应区分包含/未包含')
    assert.ok(pricingCss.includes('.studio-pricing { margin-top: 56px; }'), '价格方案只负责纵向间距，版心由 StudioHome 统一提供')
    assert.ok(pricingCss.includes('border-radius: 12px'), '套餐卡片圆角应为 12px')
    // 卡片图标：Emoji / 文本 与 图片路径必须分流渲染，否则 Emoji 会被当成坏图 src
    assert.ok(blocks.includes('studio-card-emoji'), '卡片图标应支持 Emoji / 文本渲染')
    assert.ok(blocks.includes('isImageIcon(c.icon)'), '图片图标与 Emoji 应分流')
    assert.ok(!blocks.includes('<img :src="c.icon"'), '不得把 Emoji 直接当图片 src')
    assert.ok(css.includes('.studio-gallery-arrow'), '带链接的图片墙条目应有跳转角标')
    // 圆角统一 12px：CTA / 卡片组 / 图片墙
    const ctaRule = css.slice(css.indexOf('.studio-cta {'), css.indexOf('.studio-cta-title'))
    assert.ok(ctaRule.includes('border-radius: 12px'), 'CTA 圆角应为 12px')
    assert.ok(!ctaRule.includes('gradient'), 'CTA 不再使用渐变背景')
    const cardRule = css.slice(css.indexOf('.studio-card {'), css.indexOf('.studio-card:hover'))
    assert.ok(cardRule.includes('border-radius: 12px'), '卡片组圆角应为 12px')
    const galleryRule = css.slice(css.indexOf('.studio-gallery-item {'), css.indexOf('.studio-gallery-item:hover'))
    assert.ok(galleryRule.includes('border-radius: 12px'), '图片墙圆角应为 12px')
    // 页脚文案靠右
    const infoRule = css.slice(css.indexOf('.studio-footer-info {'), css.indexOf('.studio-footer-links'))
    assert.ok(infoRule.includes('text-align: right'), '页脚信息应右对齐')
    assert.ok(infoRule.includes('align-items: flex-end'), '页脚信息列应靠右缘')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：free 态仅配色 → 无布局文件', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, { theme: { preset: 'ocean' } })
    assert.deepEqual([...plan.files.keys()], ['theme/index.mts', 'theme-user.ts', 'theme/studio/palette.css'])
    assert.ok(!plan.files.get('theme/index.mts')!.includes('StudioLayout'))
  } finally { rmTmp(root) }
})

ok('planThemeFiles：自定义 CSS 生成独立文件，入口最后引入（压过 palette / studio.css）', () => {
  const { root, vpDir } = mkTmp()
  try {
    const css = '.vp-doc h1 { font-size: 40px; }\n.VPNav { display: none; }'
    const plan = planThemeFiles(vpDir, { ...fullTheme, theme: { ...fullTheme.theme, customCss: css } })
    const entry = plan.files.get('theme/index.mts')!
    const custom = plan.files.get('theme/studio/custom.css')
    assert.ok(custom, '应生成 theme/studio/custom.css')
    assert.ok(custom!.includes(THEME_MARKER), '生成文件必须带 Studio 标记，便于幂等同步/清理')
    assert.ok(custom!.includes('.vp-doc h1 { font-size: 40px; }'))
    assert.ok(entry.includes("import './studio/custom.css'"), '入口应引入自定义 CSS')
    assert.ok(entry.indexOf("import './studio/palette.css'") < entry.indexOf("import './studio/custom.css'"), '自定义 CSS 必须在 palette 之后')
    assert.ok(entry.indexOf("import './studio/studio.css'") < entry.indexOf("import './studio/custom.css'"), '自定义 CSS 必须在 studio.css 之后')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：仅自定义 CSS（无配色/区块）也能生成入口，空白内容不生成', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, { theme: { customCss: '.x { color: red; }' } })
    assert.deepEqual([...plan.files.keys()], ['theme/index.mts', 'theme-user.ts', 'theme/studio/custom.css'])
    assert.ok(plan.files.get('theme/index.mts')!.includes("import './studio/custom.css'"))
    const blank = planThemeFiles(vpDir, { theme: { customCss: '   \n  ' } })
    assert.equal(blank.files.size, 0, '空白 CSS 不应生成空文件/空入口')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：custom 态未融合 → 自定义 CSS 并入 head 注入文件', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'user-theme' }")
    const plan = planThemeFiles(vpDir, { theme: { preset: 'ocean', customCss: '.VPSidebar { width: 280px; }' } })
    assert.equal(plan.files.size, 0, 'custom 态不得写入用户主题目录')
    assert.ok(plan.injectCss && plan.injectCss.includes('--vp-c-brand-1'), '配色仍应注入')
    assert.ok(plan.injectCss!.includes('.VPSidebar { width: 280px; }'), '自定义 CSS 应一并注入')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：custom + compose → 自定义 CSS 走生成文件，不再叠加注入', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'user-theme' }")
    const plan = planThemeFiles(vpDir, { theme: { compose: true, customCss: '.studio-x { color: blue; }' } })
    const entry = plan.files.get('theme/index.mts')!
    assert.ok(entry.includes("import './studio/custom.css'"), '融合入口应引入自定义 CSS')
    assert.ok(plan.files.get('theme/studio/custom.css')!.includes('.studio-x { color: blue; }'))
    assert.ok(!entry.includes('StudioLayout'), '仅自定义 CSS 时不应替换用户 Layout')
    assert.equal(plan.injectCss, null, '融合态不得重复注入 head')
  } finally { rmTmp(root) }
})

// ---------- 用户扩展钩子 theme-user.ts（文档组件全局注册） ----------

ok('buildEntryContent：入口带 theme-user glob 钩子，enhanceApp 链式调用', () => {
  const { root, vpDir } = mkTmp()
  try {
    for (const cfg of [fullTheme, { theme: { preset: 'ocean' } }]) {
      const entry = planThemeFiles(vpDir, cfg).files.get('theme/index.mts')!
      assert.ok(entry.includes("import.meta.glob('../theme-user.{ts,mts,js,mjs}', { eager: true })"), '入口缺少用户扩展 glob')
      assert.ok(entry.includes('async enhanceApp(ctx: EnhanceAppContext)'), '入口缺少 enhanceApp 钩子')
      assert.ok(entry.includes('m.enhanceApp ?? m.default?.enhanceApp'), '应同时支持具名与 default 导出的 enhanceApp')
      assert.ok(entry.includes(THEME_MARKER), '入口仍需带 Studio 标记')
    }
  } finally { rmTmp(root) }
})

ok('planThemeFiles：播种 theme-user.ts（无 Studio 标记、内容含用法示例、仅缺失时播种）', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, fullTheme)
    const seed = plan.files.get('theme-user.ts')
    assert.ok(seed, '首次规划应播种 theme-user.ts')
    assert.ok(!seed!.includes(THEME_MARKER), '播种文件绝不能带标记，否则会被 sync 覆盖/清理误删')
    assert.ok(seed!.includes('export function enhanceApp'), '种子应导出 enhanceApp')
    assert.ok(seed!.includes('app.component'), '种子应含全局注册组件示例')

    // 已存在（哪怕内容被用户改掉）→ 不进 plan，用户文件绝不被触碰
    const abs = path.join(vpDir, 'theme-user.ts')
    fs.writeFileSync(abs, 'export function enhanceApp() { /* mine */ }')
    const plan2 = planThemeFiles(vpDir, fullTheme)
    assert.ok(!plan2.files.has('theme-user.ts'), '已存在的用户扩展文件不得进 plan')

    // 其他扩展名（.js）也算存在，不播种 .ts
    fs.rmSync(abs)
    fs.writeFileSync(path.join(vpDir, 'theme-user.js'), 'export function enhanceApp() {}')
    const plan3 = planThemeFiles(vpDir, fullTheme)
    assert.ok(!plan3.files.has('theme-user.ts'), '已有 theme-user.js 时不应再播种 .ts')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：空 theme → 不播种 theme-user.ts（无入口时钩子无处挂载）', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, {})
    assert.equal(plan.files.size, 0)
  } finally { rmTmp(root) }
})

ok('planThemeFiles：theme-user.ts 不影响 themeState 门控', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.writeFileSync(path.join(vpDir, 'theme-user.ts'), 'export function enhanceApp() {}')
    assert.equal(detectThemeState(vpDir), 'free', 'theme 目录外的用户文件不得把状态翻成 custom')
    const plan = planThemeFiles(vpDir, fullTheme)
    assert.ok(plan.files.has('theme/studio/StudioFooter.vue'), '门控功能不受用户扩展文件影响')
  } finally { rmTmp(root) }
})

ok('syncThemeFiles：theme-user.ts 播种后用户修改永不被回写、清空后保留', () => {
  const { root, vpDir } = mkTmp()
  try {
    const backup = new BackupManager(vpDir, root)
    const r1 = syncThemeFiles(vpDir, fullTheme, backup)
    assert.ok(r1.created.includes('theme-user.ts'), `应播种 theme-user.ts，got ${JSON.stringify(r1.created)}`)
    const abs = path.join(vpDir, 'theme-user.ts')

    // 用户写入自己的注册代码
    fs.writeFileSync(abs, 'export function enhanceApp() { /* my registrations */ }')
    const r2 = syncThemeFiles(vpDir, fullTheme, backup)
    assert.ok(fs.readFileSync(abs, 'utf-8').includes('my registrations'), '用户修改被回写！')
    assert.ok(!r2.updated.includes('theme-user.ts'))
    assert.ok(!r2.removed.includes('theme-user.ts'))

    // 主题清空 → theme 目录消失，但用户扩展文件保留（它是用户内容）
    const r3 = syncThemeFiles(vpDir, {}, backup)
    assert.ok(!fs.existsSync(path.join(vpDir, 'theme')), 'theme 目录未被 rmdir')
    assert.ok(fs.existsSync(abs), 'theme-user.ts 是用户文件，清空主题时不得删除')
    assert.ok(fs.readFileSync(abs, 'utf-8').includes('my registrations'))

    // 用户主动删除 → 下次保存重新播种（入口 glob 依赖它才有意义）
    fs.rmSync(abs)
    const r4 = syncThemeFiles(vpDir, fullTheme, backup)
    assert.ok(r4.created.includes('theme-user.ts'), '用户删除后应重新播种')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：仅广告位也生成布局，卡片经 #aside-ads-before 渲染且过滤空条目', () => {
  const { root, vpDir } = mkTmp()
  try {
    const cfg: StudioConfig = {
      features: {
        ads: {
          enabled: true,
          items: [
            { title: 'CodeRabbit', image: '/images/coderabbit.svg', link: 'https://coderabbit.ai', description: '评审' },
            { title: '' },
            { title: '无内容' }
          ]
        }
      }
    }
    const plan = planThemeFiles(vpDir, cfg)
    const keys = [...plan.files.keys()]
    assert.ok(keys.includes('theme/studio/StudioLayout.vue'))
    assert.ok(keys.includes('theme/studio/StudioAds.vue'))
    // 关闭的部件不落盘：只开广告位时不能带上首页 / 页脚
    assert.ok(!keys.includes('theme/studio/StudioHome.vue'), '未启用首页区块时不应生成 StudioHome')
    assert.ok(!keys.includes('theme/studio/HomeBlock.vue'), '未启用首页区块时不应生成 HomeBlock')
    assert.ok(!keys.includes('theme/studio/StudioPricing.vue'), '未启用价格方案时不应生成 StudioPricing')
    assert.ok(!keys.includes('theme/studio/StudioFooter.vue'), '未启用页脚时不应生成 StudioFooter')
    const layout = plan.files.get('theme/studio/StudioLayout.vue')!
    assert.ok(layout.includes('#aside-ads-before'), '自定义广告必须在原生 Carbon Ads 之前')
    assert.ok(layout.includes('<StudioAds :items="themeData.ads" />'))
    assert.ok(!layout.includes('StudioHome'), '布局不应 import 未启用的首页部件')
    assert.ok(!layout.includes('StudioFooter'), '布局不应 import 未启用的页脚部件')
    assert.ok(!layout.includes('useData'), '无页脚时不应引入 useData')
    const adsVue = plan.files.get('theme/studio/StudioAds.vue')!
    assert.ok(!adsVue.includes('studio-ad-badge'), '广告角标已按新版设计移除')
    assert.ok(adsVue.includes('sponsored noopener noreferrer'), '外链必须带 sponsored')
    const data = plan.files.get('theme/studio/theme-data.mjs')!
    assert.ok(data.includes('CodeRabbit'))
    assert.ok(!data.includes('无内容'), '既无图片也无链接的空条目应被过滤')
    assert.ok(!data.includes('homeOrder'), '未启用首页区块时不应写 homeOrder')
    assert.ok(!data.includes('pricing'), '未启用价格方案时不应写 pricing')
    assert.ok(!data.includes('footer'), '未启用页脚时不应写 footer')
    const css = plan.files.get('theme/studio/studio.css')!
    assert.ok(!css.includes('.studio-ad-badge'), '角标样式应一并移除')
    assert.ok(
      css.includes('.studio-ads-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; }'),
      '自定义广告必须单列铺满 aside'
    )
    assert.ok(css.includes('border-radius: 7px'), '广告卡片圆角应为 7px')
    assert.ok(
      css.includes('.studio-ad-card:hover { border-color: var(--vp-c-brand-1)'),
      '悬停必须对无链接（div）卡片同样生效'
    )
    assert.ok(css.includes('border: 2px solid var(--vp-c-bg-soft)'), '默认边框 2px 且与卡片背景同色')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：仅价格方案也生成布局，无有效套餐时不生成', () => {
  const { root, vpDir } = mkTmp()
  try {
    const cfg: StudioConfig = {
      features: {
        pricing: {
          enabled: true,
          title: '价格方案',
          plans: [
            { name: '专业版', price: '¥ 199', priceSuffix: '/ 月', recommended: true, features: [{ text: '500 万 Token / 月' }, { text: '空间 API', included: false }] },
            { name: '', features: [] }
          ]
        }
      }
    }
    const plan = planThemeFiles(vpDir, cfg)
    assert.ok(plan.files.has('theme/studio/StudioPricing.vue'), '价格方案应生成独立组件')
    assert.ok(plan.files.get('theme/studio/StudioLayout.vue')!.includes('<StudioHome'), '布局应通过 StudioHome 挂载首页区块')
    const data = plan.files.get('theme/studio/theme-data.mjs')!
    assert.ok(data.includes('专业版'))
    assert.ok(data.includes('"included": true'), '包含的权益应写入 true')
    assert.ok(data.includes('"included": false'), '未包含的权益应写入 false')
    const empty = planThemeFiles(vpDir, { features: { pricing: { enabled: true, plans: [{ name: '', features: [] }] } } })
    assert.equal(empty.files.size, 0, '无有效套餐时不应生成主题文件')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：只开页脚时只生成页脚部件（不 import 首页/广告）', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, {
      features: { footer: { enabled: true, copyright: '© 2026 Studio' } }
    })
    const keys = [...plan.files.keys()]
    assert.ok(keys.includes('theme/studio/StudioFooter.vue'))
    assert.ok(!keys.includes('theme/studio/StudioHome.vue'))
    assert.ok(!keys.includes('theme/studio/HomeBlock.vue'))
    assert.ok(!keys.includes('theme/studio/StudioPricing.vue'))
    assert.ok(!keys.includes('theme/studio/StudioAds.vue'))
    const layout = plan.files.get('theme/studio/StudioLayout.vue')!
    assert.ok(layout.includes('<StudioFooter'))
    assert.ok(layout.includes('useData'), '页脚需要 frontmatter，应引入 useData')
    assert.ok(!layout.includes('StudioHome'))
    assert.ok(!layout.includes('StudioAds'))
    const data = JSON.parse(
      plan.files.get('theme/studio/theme-data.mjs')!.split('export default ')[1]
    ) as Record<string, unknown>
    assert.deepEqual(Object.keys(data), ['footer'], '只开页脚时 theme-data 只应包含 footer')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：只开首页区块时生成 StudioHome + 子组件，不生成页脚/广告', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, {
      features: { homeBlocks: [{ type: 'cta', title: '开始使用', primaryText: '进入', primaryLink: '/start' }] }
    })
    const keys = [...plan.files.keys()]
    assert.ok(keys.includes('theme/studio/StudioHome.vue'))
    assert.ok(keys.includes('theme/studio/HomeBlock.vue'))
    assert.ok(keys.includes('theme/studio/StudioPricing.vue'), 'StudioHome 静态 import 了价格组件，需一并落盘')
    assert.ok(!keys.includes('theme/studio/StudioFooter.vue'))
    assert.ok(!keys.includes('theme/studio/StudioAds.vue'))
    const layout = plan.files.get('theme/studio/StudioLayout.vue')!
    assert.ok(layout.includes('<StudioHome'))
    assert.ok(!layout.includes('StudioFooter'))
    assert.ok(!layout.includes('StudioAds'))
    const data = JSON.parse(
      plan.files.get('theme/studio/theme-data.mjs')!.split('export default ')[1]
    ) as Record<string, unknown>
    assert.deepEqual(Object.keys(data), ['homeBlocks', 'homeOrder', 'pricing'])
  } finally { rmTmp(root) }
})

ok('syncThemeFiles：关闭功能后旧部件与 manifest 一并清理', () => {
  const { root, vpDir } = mkTmp()
  try {
    const backup = new BackupManager(vpDir, root)
    syncThemeFiles(vpDir, fullTheme, backup)
    const r = syncThemeFiles(
      vpDir,
      { features: { footer: { enabled: true, copyright: '© 2026 Studio' } } },
      backup
    )
    for (const file of ['StudioHome.vue', 'HomeBlock.vue', 'StudioPricing.vue']) {
      assert.ok(r.removed.includes(`theme/studio/${file}`), `${file} 应被清理`)
      assert.ok(!fs.existsSync(path.join(vpDir, 'theme', 'studio', file)), `${file} 文件应已删除`)
    }
    const manifest = readThemeManifest(vpDir)!
    assert.ok(manifest.files.includes('theme/studio/StudioFooter.vue'))
    assert.ok(!manifest.files.includes('theme/studio/StudioHome.vue'))
  } finally { rmTmp(root) }
})


ok('planThemeFiles：首页版式顺序写入 theme-data，缺省与旧版顺序一致', () => {
  const { root, vpDir } = mkTmp()
  try {
    const parse = (content: string): { homeOrder: string[] } => {
      return JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1))
    }
    const custom = planThemeFiles(vpDir, {
      ...fullTheme,
      features: { ...fullTheme.features, homeOrder: ['pricing', 'gallery', 'cta', 'cards'] }
    })
    const customData = parse(custom.files.get('theme/studio/theme-data.mjs')!)
    assert.deepEqual(customData.homeOrder, ['pricing', 'gallery', 'cta', 'cards'])

    const fallback = parse(planThemeFiles(vpDir, fullTheme).files.get('theme/studio/theme-data.mjs')!)
    assert.deepEqual(fallback.homeOrder, ['cta', 'cards', 'gallery', 'pricing'], '缺省顺序必须等于旧版渲染顺序')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：custom 态 → 不生成文件、产出注入 CSS 与 skipped', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'x' }")
    const plan = planThemeFiles(vpDir, fullTheme)
    assert.equal(plan.files.size, 0)
    assert.ok(plan.injectCss && plan.injectCss.includes('--vp-c-brand-1'))
    assert.ok(plan.skipped && plan.skipped.includes('自定义主题'))
    assert.equal(detectThemeState(vpDir), 'custom')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：custom 态广告位不可用并给出提示', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'user-theme' }")
    // 用「有图 or 有链接」的真实条目：只有 title 的历史条目不算可渲染内容（resolveFeatureState.effective=false）
    const plan = planThemeFiles(vpDir, { features: { ads: { enabled: true, items: [{ link: 'https://x' }] } } })
    assert.equal(plan.files.size, 0)
    assert.ok(plan.skipped && plan.skipped.includes('广告位'))
  } finally { rmTmp(root) }
})

ok('planThemeFiles：广告条目只有历史 title 字段 → 不生成布局（与 effective 判据一致）', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, { features: { ads: { enabled: true, items: [{ title: 'x' }] } } })
    assert.equal(plan.files.size, 0, '无图无链接的条目渲染不出卡片，不应生成布局文件')
  } finally { rmTmp(root) }
})

// ---------- 融合模式：保留用户主题能力，仅替换 Layout ----------

const composeTheme: StudioConfig = {
  theme: {
    ...fullTheme.theme,
    compose: true
  },
  features: fullTheme.features
}

ok('planThemeFiles：custom + compose → 生成遮蔽入口并 extends 用户主题', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'user-theme' }")
    assert.equal(detectThemeState(vpDir), 'custom')
    assert.equal(canComposeTheme(vpDir), true, 'index.ts 应可被 index.mts 遮蔽')

    const plan = planThemeFiles(vpDir, composeTheme)
    const entry = plan.files.get('theme/index.mts')
    assert.ok(entry, '应生成 theme/index.mts 融合入口')
    assert.ok(entry!.includes("import userTheme from './index.ts'"), '入口应显式导入用户入口')
    assert.ok(entry!.includes('extends: userTheme'), '入口应 extends 用户主题（保留 enhanceApp/setup）')
    assert.ok(entry!.includes('...userTheme'), '应展开用户主题对象（保留 NotFound 等字段）')
    assert.ok(entry!.includes('Layout: StudioLayout'), '有区块/页脚需求时应替换 Layout')
    assert.ok(entry!.includes(THEME_MARKER), '融合入口也必须是 Studio 可识别文件')
    assert.ok(plan.files.has('theme/studio/StudioLayout.vue'))
    assert.equal(plan.injectCss, null, '融合态配色走生成文件，不应再叠加 head 注入')
    assert.equal(plan.skipped, undefined)
    // 用户入口原文件绝不被写入 plan
    assert.ok(!plan.files.has('theme/index.ts'))
  } finally { rmTmp(root) }
})

ok('planThemeFiles：custom + compose 广告位可用 → 生成布局并渲染广告', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'user-theme' }")
    const plan = planThemeFiles(vpDir, {
      theme: { compose: true },
      features: { ads: { enabled: true, items: [{ image: '/images/ad.png', link: 'https://example.com' }] } }
    })
    const entry = plan.files.get('theme/index.mts')!
    assert.ok(entry.includes('Layout: StudioLayout'), '有广告位时应使用 Studio 布局')
    assert.ok(plan.files.has('theme/studio/StudioAds.vue'))
    assert.ok(plan.files.get('theme/studio/StudioLayout.vue')!.includes('#aside-ads-before'))
    assert.ok(plan.files.get('theme/studio/theme-data.mjs')!.includes('/images/ad.png'))
    assert.equal(plan.skipped, undefined)
  } finally { rmTmp(root) }
})

ok('planThemeFiles：custom + compose 仅配色 → 不覆盖用户 Layout', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'user-theme' }")
    const plan = planThemeFiles(vpDir, { theme: { preset: 'ocean', compose: true } })
    const entry = plan.files.get('theme/index.mts')!
    assert.ok(entry.includes("import './studio/palette.css'"), '仅配色也应引入 palette')
    assert.ok(!entry.includes('StudioLayout'), '没有区块/页脚/广告时不得覆盖用户 Layout')
    assert.ok(!entry.includes('Layout: StudioLayout'))
    assert.ok(entry.includes('extends: userTheme'))
    assert.ok(plan.files.has('theme/studio/palette.css'))
  } finally { rmTmp(root) }
})

ok('planThemeFiles：custom + compose 无法遮蔽 index.mjs → 降级并说明', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.mjs'), 'export default {}')
    assert.equal(canComposeTheme(vpDir), false, 'index.mjs 已是最高优先级，不能被遮蔽')
    const plan = planThemeFiles(vpDir, composeTheme)
    assert.equal(plan.files.size, 0)
    assert.ok(plan.skipped && plan.skipped.includes('index.mjs'))
    // 仍保留 custom 态兜底：配色经 head 注入
    assert.ok(plan.injectCss && plan.injectCss.includes('--vp-c-brand-1'))
  } finally { rmTmp(root) }
})

ok('planThemeFiles：融合入口多次 sync 幂等（不会把自己的入口当成用户入口）', () => {
  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.ts'), "export default { extends: 'user-theme' }")
    const backup = new BackupManager(vpDir, root)
    syncThemeFiles(vpDir, composeTheme, backup)
    // 第二次规划：index.mts 已存在且是 Studio 文件，必须仍找到用户 index.ts 作为基座
    const plan2 = planThemeFiles(vpDir, composeTheme)
    const entry2 = plan2.files.get('theme/index.mts')!
    assert.ok(entry2.includes("import userTheme from './index.ts'"))
    assert.ok(entry2.includes('extends: userTheme'))
    assert.ok(!entry2.includes('...DefaultTheme'), '不得退化为 DefaultTheme 基座')
  } finally { rmTmp(root) }
})

ok('syncThemeFiles：融合入口随开关增删，用户文件与目录永不被动', () => {

  const { root, vpDir } = mkTmp()
  try {
    fs.mkdirSync(path.join(vpDir, 'theme'), { recursive: true })
    const userEntry = path.join(vpDir, 'theme', 'index.ts')
    const userLayout = path.join(vpDir, 'theme', 'Layout.vue')
    fs.writeFileSync(userEntry, "export default { extends: 'user-theme' }")
    fs.writeFileSync(userLayout, '<template><div>my layout</div></template>')
    const backup = new BackupManager(vpDir, root)

    const r1 = syncThemeFiles(vpDir, composeTheme, backup)
    assert.ok(r1.created.includes('theme/index.mts'), `应创建融合入口，got ${JSON.stringify(r1)}`)
    assert.ok(fs.existsSync(userEntry), '用户入口不得被改动')
    assert.ok(fs.existsSync(userLayout), '用户 Layout 不得被改动')
    assert.ok(fs.readFileSync(userEntry, 'utf-8').includes('user-theme'))
    assert.equal(detectThemeState(vpDir), 'custom')
    // 已有用户目录绝不能记成 Studio 创建（否则清空时可能 rmdir 用户目录）
    assert.equal(readThemeManifest(vpDir)!.themeDirCreated, false)

    // 关闭融合模式 → 只删除 Studio 标记文件，用户目录与文件保留
    const r2 = syncThemeFiles(vpDir, { theme: { preset: 'ocean' } }, backup)
    assert.ok(r2.removed.includes('theme/index.mts'))
    assert.ok(!fs.existsSync(path.join(vpDir, 'theme', 'index.mts')))
    assert.ok(fs.existsSync(userEntry), '用户入口不得被删除')
    assert.ok(fs.existsSync(userLayout), '用户 Layout 不得被删除')
    assert.ok(fs.existsSync(path.join(vpDir, 'theme')))
    assert.equal(detectThemeState(vpDir), 'custom')
  } finally { rmTmp(root) }
})

ok('planThemeFiles：空 theme → 无产出（触发清理）', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, {})
    assert.equal(plan.files.size, 0)
    assert.equal(plan.injectCss, null)
  } finally { rmTmp(root) }
})

// ---------- syncThemeFiles：真实落盘与清理 ----------

ok('syncThemeFiles：创建→幂等→变更→清空后目录必须消失（悬空目录回归锁）', () => {
  const { root, vpDir } = mkTmp()
  try {
    const backup = new BackupManager(vpDir, root)

    const r1 = syncThemeFiles(vpDir, fullTheme, backup)
    assert.ok(r1.created.length >= 7, `首次应生成全部文件，got ${JSON.stringify(r1)}`)
    assert.equal(detectThemeState(vpDir), 'studio')
    assert.ok(fs.existsSync(path.join(vpDir, 'theme', 'index.mts')))
    const manifest = readThemeManifest(vpDir)
    assert.ok(manifest && manifest.themeDirCreated === true)

    // 幂等：内容未变 → 零写入
    const r2 = syncThemeFiles(vpDir, fullTheme, backup)
    assert.equal(r2.created.length, 0)
    assert.equal(r2.updated.length, 0)
    assert.equal(r2.removed.length, 0)

    // 变更：去掉布局需求 → 布局文件删除、palette 保留
    const r3 = syncThemeFiles(vpDir, { theme: { preset: 'ocean' } }, backup)
    assert.ok(r3.removed.includes('theme/studio/StudioLayout.vue'))
    assert.ok(fs.existsSync(path.join(vpDir, 'theme', 'index.mts')))

    // 清空：theme 目录必须整体消失（悬空目录 = 构建炸）
    const r4 = syncThemeFiles(vpDir, {}, backup)
    assert.ok(r4.removed.includes('theme/index.mts'))
    assert.ok(!fs.existsSync(path.join(vpDir, 'theme')), 'theme 目录未被 rmdir，会炸构建')
    assert.equal(readThemeManifest(vpDir), null)
    assert.equal(detectThemeState(vpDir), 'free')
  } finally { rmTmp(root) }
})

ok('syncThemeFiles：用户覆盖入口转 custom 后，绝不删用户文件', () => {
  const { root, vpDir } = mkTmp()
  try {
    const backup = new BackupManager(vpDir, root)
    const cfg: StudioConfig = { ...fullTheme, theme: { ...fullTheme.theme, customCss: '.my-custom { color: red; }' } }
    syncThemeFiles(vpDir, cfg, backup)
    // 自定义 CSS 先随生成态落盘
    assert.ok(fs.existsSync(path.join(vpDir, 'theme', 'studio', 'custom.css')))
    // 用户改写了入口（标记没了）
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.mts'), "export default { extends: 'user-theme' }")
    assert.equal(detectThemeState(vpDir), 'custom')
    const r = syncThemeFiles(vpDir, cfg, backup)
    // 用户入口原样保留
    assert.ok(fs.readFileSync(path.join(vpDir, 'theme', 'index.mts'), 'utf-8').includes('user-theme'))
    assert.ok(r.skipped, 'custom 态应带 skipped 说明')
    // 注入文件产出：配色 + 自定义 CSS 同一文件
    const inject = path.join(vpDir, '.studio', 'theme-palette.css')
    assert.ok(fs.existsSync(inject))
    assert.ok(fs.readFileSync(inject, 'utf-8').includes('.my-custom { color: red; }'), '自定义 CSS 应并入注入文件')
    // 生成的 custom.css 应被清理，避免残留 Studio 标记文件
    assert.ok(!fs.existsSync(path.join(vpDir, 'theme', 'studio', 'custom.css')))
    // 主题清空 → 注入文件删除
    syncThemeFiles(vpDir, {}, backup)
    assert.ok(!fs.existsSync(inject))
  } finally { rmTmp(root) }
})

ok('syncThemeFiles：广告文件随配置增删，manifest 同步且清空后目录消失', () => {
  const { root, vpDir } = mkTmp()
  try {
    const backup = new BackupManager(vpDir, root)
    const cfg: StudioConfig = { features: { ads: { enabled: true, items: [{ title: 'a', link: 'https://x' }] } } }
    const r1 = syncThemeFiles(vpDir, cfg, backup)
    assert.ok(r1.created.includes('theme/studio/StudioAds.vue'))
    assert.ok(readThemeManifest(vpDir)!.files.includes('theme/studio/StudioAds.vue'))
    const r2 = syncThemeFiles(vpDir, {}, backup)
    assert.ok(r2.removed.includes('theme/studio/StudioAds.vue'))
    assert.ok(!fs.existsSync(path.join(vpDir, 'theme')), '清空后 theme 目录必须 rmdir')
  } finally { rmTmp(root) }
})

ok('cleanupThemeFiles：删除不在 manifest 的标记孤儿文件、保留用户文件', () => {
  const { root, vpDir } = mkTmp()
  try {
    const backup = new BackupManager(vpDir, root)
    syncThemeFiles(vpDir, fullTheme, backup)
    // 模拟历史遗留：带标记但不在 manifest 的文件
    fs.writeFileSync(path.join(vpDir, 'theme', 'studio', 'OldBlock.vue'), `<!-- ${THEME_MARKER} -->\n<template><div/></template>`)
    fs.writeFileSync(path.join(vpDir, 'theme', 'mine.md'), 'user file')
    const removed = cleanupThemeFiles(vpDir, backup)
    assert.ok(removed.includes('theme/studio/OldBlock.vue'), `孤儿应被清理，got ${JSON.stringify(removed)}`)
    assert.ok(!removed.includes('theme/index.mts'), 'manifest 内的在位文件不算孤儿')
    assert.ok(fs.existsSync(path.join(vpDir, 'theme', 'index.mts')))
    assert.ok(fs.existsSync(path.join(vpDir, 'theme', 'mine.md')), '用户文件绝不删')
  } finally { rmTmp(root) }
})

console.log(`theme.test: ${passed} passed`)
