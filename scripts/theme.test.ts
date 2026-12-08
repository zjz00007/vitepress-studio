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
import { isValidTheme } from '../src/server/studioConfig.js'
import {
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

ok('buildPaletteCss：footer.enabled 隐藏原生页脚', () => {
  const css = buildPaletteCss({ preset: 'ocean', footer: { enabled: true } })
  assert.ok(css.includes('.VPFooter {') && css.includes('display: none;'))
})

ok('buildPaletteCss：手动 brand 覆盖预设', () => {
  const css = buildPaletteCss({ preset: 'ocean', brand: { light: '#123456', dark: '#654321' } })
  assert.ok(css.includes('#123456'), 'brand-3 应为手动 light 色')
})

// ---------- isValidTheme ----------

ok('isValidTheme：合法结构通过', () => {
  assert.ok(isValidTheme({}))
  assert.ok(isValidTheme({ preset: 'ocean', brand: { light: '#0284c7', dark: '#38bdf8' } }))
  assert.ok(isValidTheme({
    footer: { enabled: true, logo: '/images/logo.png', copyright: '© x', icp: '陕ICP备x', policeCode: '陕公网安备 61040402000129 号', links: [{ text: 'a', link: '/a' }] },
    homeBlocks: [
      { type: 'cta', title: 't', primaryText: 'p', primaryLink: '/p' },
      { type: 'cards', items: [{ title: 'c', link: '/c', __uid: 'x' }] },
      { type: 'gallery', items: [{ image: '/i.png' }] }
    ]
  }))
})

ok('isValidTheme：非法结构拒绝', () => {
  assert.ok(!isValidTheme('x'))
  assert.ok(!isValidTheme({ unknown: 1 }))
  assert.ok(!isValidTheme({ preset: 'nope' }))
  assert.ok(!isValidTheme({ brand: { light: 'red' } }))
  assert.ok(!isValidTheme({ footer: { enabled: 'yes' } }))
  assert.ok(!isValidTheme({ footer: { links: [{ text: 'a' }] } }))
  assert.ok(!isValidTheme({ homeBlocks: [{ type: 'weird' }] }))
  assert.ok(!isValidTheme({ homeBlocks: [{ type: 'cta' }] }))
  assert.ok(!isValidTheme({ homeBlocks: [{ type: 'cards', items: 'x' }] }))
})

ok('isValidTheme：ads 合法结构通过 / 非法结构拒绝', () => {
  // title 已不是必填（UI 只留图片与链接），只给图片同样合法
  assert.ok(isValidTheme({ ads: { enabled: true, items: [{ title: '赞助商', image: '/images/a.png', link: 'https://x', description: 'd', __uid: 'u' }] } }))
  assert.ok(isValidTheme({ ads: { items: [{ image: '/a.png' }] } }))
  assert.ok(isValidTheme({ ads: { items: [{ link: 'https://x' }] } }))
  assert.ok(!isValidTheme({ ads: 'x' }))
  assert.ok(!isValidTheme({ ads: { enabled: 'yes' } }))
  assert.ok(!isValidTheme({ ads: { items: {} } }))
  // 填了就必须是字符串（历史字段同样受限）
  assert.ok(!isValidTheme({ ads: { items: [{ image: 1 }] } }))
  assert.ok(!isValidTheme({ ads: { items: [{ title: 't', link: 1 }] } }))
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
    preset: 'ocean',
    footer: { enabled: true, copyright: '© 2026 测试', icp: '陕ICP备123号', policeCode: '61040402000129' },
    homeBlocks: [{ type: 'cta', title: '开始使用', primaryText: '立即咨询', primaryLink: '/contact' }]
  }
}

ok('planThemeFiles：free 态完整主题 → 入口+布局+数据+样式', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, fullTheme)
    const keys = [...plan.files.keys()]
    assert.ok(keys.includes('theme/index.mts'))
    assert.ok(keys.includes('theme/studio/StudioLayout.vue'))
    assert.ok(keys.includes('theme/studio/HomeBlocks.vue'))
    assert.ok(keys.includes('theme/studio/StudioFooter.vue'))
    assert.ok(keys.includes('theme/studio/theme-data.mjs'))
    assert.ok(keys.includes('theme/studio/palette.css'))
    assert.ok(keys.includes('theme/studio/studio.css'))
    assert.equal(plan.injectCss, null)
    assert.ok(plan.files.get('theme/index.mts')!.includes(THEME_MARKER))
    assert.ok(plan.files.get('theme/index.mts')!.includes("import './studio/palette.css'"))
    assert.ok(plan.files.get('theme/studio/theme-data.mjs')!.includes('陕ICP备123号'))
    const footerVue = plan.files.get('theme/studio/StudioFooter.vue')!
    assert.ok(footerVue.includes('https://www.sssi.cn/images/beian.png'), '公安备案官方图标缺失')
    assert.ok(footerVue.includes('{{ footer.policeCode }}'), '应原样输出用户填写的完整备案文字')
    assert.ok(footerVue.includes('https://beian.mps.gov.cn/'), '公安备案官网链接缺失')
  } finally { rmTmp(root) }
})

ok('生成样式：首页区块与页脚共用官方 1152 内容列，页脚仅首页显示', () => {
  const { root, vpDir } = mkTmp()
  try {
    const plan = planThemeFiles(vpDir, fullTheme)
    const css = plan.files.get('theme/studio/studio.css')!
    const layout = plan.files.get('theme/studio/StudioLayout.vue')!
    const blocks = plan.files.get('theme/studio/HomeBlocks.vue')!
    assert.ok(css.includes('.studio-home-blocks { padding: 0 24px; }'), '外层留白应走官方 24/48/64 断点')
    assert.ok(css.includes('@media (min-width: 640px) { .studio-home-blocks { padding: 0 48px; } }'))
    assert.ok(css.includes('@media (min-width: 960px) { .studio-home-blocks { padding: 0 64px; } }'))
    assert.ok(css.includes('.studio-home-blocks-inner { max-width: 1152px; margin: 0 auto; }'), '内层须与官方 hero/features 同宽')
    assert.ok(css.includes('.studio-footer-inner {'), '缺少页脚内容列')
    const footerRule = css.slice(css.indexOf('.studio-footer-inner {'), css.indexOf('.studio-footer-logo'))
    assert.ok(footerRule.includes('max-width: 1152px'), '页脚应与内容区同宽，而非旧的 1280px')
    assert.ok(layout.includes("frontmatter.layout === 'home'"), '富页脚不应出现在文档页')
    assert.ok(blocks.includes('studio-home-blocks-inner'), '区块模板缺少内容列包裹')
    assert.ok(blocks.includes("'studio-cards-grid--' + gridCols(b.items)"), '卡片列数应随条目数变化')
    assert.ok(blocks.includes('studio-card-index'), '卡片应带两位序号（01/02…）')
    assert.ok(blocks.includes('padIndex(ci)'), '序号应由 padIndex 补零生成')
    assert.ok(blocks.includes('studio-gallery-caption'), '图片墙说明浮层缺失')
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
      theme: {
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
    const layout = plan.files.get('theme/studio/StudioLayout.vue')!
    assert.ok(layout.includes('#aside-ads-before'), '自定义广告必须在原生 Carbon Ads 之前')
    assert.ok(layout.includes('<StudioAds :items="themeData.ads" />'))
    const adsVue = plan.files.get('theme/studio/StudioAds.vue')!
    assert.ok(!adsVue.includes('studio-ad-badge'), '广告角标已按新版设计移除')
    assert.ok(adsVue.includes('sponsored noopener noreferrer'), '外链必须带 sponsored')
    const data = plan.files.get('theme/studio/theme-data.mjs')!
    assert.ok(data.includes('CodeRabbit'))
    assert.ok(!data.includes('无内容'), '既无图片也无链接的空条目应被过滤')
    const css = plan.files.get('theme/studio/studio.css')!
    assert.ok(!css.includes('.studio-ad-badge'), '角标样式应一并移除')
    assert.ok(
      css.includes('.studio-ads-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }'),
      '自定义广告必须单列铺满 aside'
    )
    assert.ok(css.includes('border-radius: 7px'), '广告卡片圆角应为 7px')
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
    const plan = planThemeFiles(vpDir, { theme: { ads: { enabled: true, items: [{ title: 'x' }] } } })
    assert.equal(plan.files.size, 0)
    assert.ok(plan.skipped && plan.skipped.includes('广告位'))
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
    syncThemeFiles(vpDir, fullTheme, backup)
    // 用户改写了入口（标记没了）
    fs.writeFileSync(path.join(vpDir, 'theme', 'index.mts'), "export default { extends: 'user-theme' }")
    assert.equal(detectThemeState(vpDir), 'custom')
    const r = syncThemeFiles(vpDir, fullTheme, backup)
    // 用户入口原样保留
    assert.ok(fs.readFileSync(path.join(vpDir, 'theme', 'index.mts'), 'utf-8').includes('user-theme'))
    assert.ok(r.skipped, 'custom 态应带 skipped 说明')
    // 注入文件产出
    assert.ok(fs.existsSync(path.join(vpDir, '.studio', 'theme-palette.css')))
    // 主题清空 → 注入文件删除
    syncThemeFiles(vpDir, {}, backup)
    assert.ok(!fs.existsSync(path.join(vpDir, '.studio', 'theme-palette.css')))
  } finally { rmTmp(root) }
})

ok('syncThemeFiles：广告文件随配置增删，manifest 同步且清空后目录消失', () => {
  const { root, vpDir } = mkTmp()
  try {
    const backup = new BackupManager(vpDir, root)
    const cfg: StudioConfig = { theme: { ads: { enabled: true, items: [{ title: 'a', link: 'https://x' }] } } }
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
