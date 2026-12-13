/**
 * column.ts / columns.ts 单元测试：父栏目聚合扫描与分组渲染。
 * 跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ancestorColumnDirs,
  buildIndexContent,
  columnAutoList,
  listBlockLinks,
  planColumnIndexWrites,
  scanColumnArticleGroups
} from '../src/server/column.js'
import { applyColumnConfig, scanColumnStats, scanColumns } from '../src/server/columns.js'
import { ContentManager } from '../src/server/content.js'
import { FileManager } from '../src/server/files.js'
import {
  columnOptions,
  columnParentOptions,
  createColumnLabelResolver
} from '../src/client/src/lib/columns.js'
import { COLUMN_SLUG_RE, MAX_COLUMN_DEPTH, columnDepth, joinColumnDir } from '../src/shared/columnPath.js'
import type { ColumnEntry, PageNode, StudioConfig } from '../src/shared/types.js'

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-columns-'))

function write(rel: string, content: string): void {
  const abs = path.join(tmp, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content, 'utf-8')
}

try {
  write('index.md', '# 首页\n')
  write('tech/guide/index.md', '# 指南\n')
  write(
    'tech/guide/a.md',
    '---\ntitle: A\ndescription: A 的一句话说明\ndate: 2024-03-01\n---\n# A\n'
  )
  write('tech/guide/deep/b.md', '---\ntitle: B\ndate: 2024-02-01\n---\n# B\n')
  write('tech/dev/c.md', '---\ntitle: C\ndate: 2024-01-01\n---\n# C\n')
  write('tech/product/d.md', '# D\n')

  console.log('[columns] scanColumns：纯分组目录升级为聚合栏目')

  const config = {
    columns: {
      tech: { label: '技术' },
      'tech/guide': { label: '规范与指南' },
      'tech/dev': { label: '开发实践' }
    }
  } as StudioConfig

  const entries = scanColumns(tmp, config)
  const tech = entries.find((c) => c.dir === 'tech')
  const guide = entries.find((c) => c.dir === 'tech/guide')

  ok('tech 没有直属文章但有后代文章 → aggregate=true', () => {
    assert.ok(tech, JSON.stringify(entries))
    assert.equal(tech.articles, 0)
    assert.equal(tech.descendantArticles, 4)
    assert.equal(tech.aggregate, true)
    assert.equal(tech.label, '技术')
  })

  ok('tech 没有 index.md 时 hasIndex=false', () => {
    assert.equal(tech!.hasIndex, false)
  })

  ok('tech/guide 保持普通栏目：直属 1 篇 + 深层子栏目 1 篇', () => {
    assert.ok(guide)
    assert.equal(guide.articles, 1)
    assert.equal(guide.descendantArticles, 1)
    assert.equal(guide.aggregate, false)
  })

  write('tech/index.md', '# 技术\n')
  const techWithIndex = scanColumns(tmp, config).find((c) => c.dir === 'tech')
  ok('创建聚合页后仍保持 aggregate=true（index.md 不算直属文章）', () => {
    assert.ok(techWithIndex)
    assert.equal(techWithIndex.hasIndex, true)
    assert.equal(techWithIndex.articles, 0)
    assert.equal(techWithIndex.aggregate, true)
  })

  write('only-index/index.md', '# 空栏目\n')
  ok('只有 index.md 的空栏目也计入（articles=0 / hasIndex=true）', () => {
    const empty = scanColumns(tmp, config).find((c) => c.dir === 'only-index')
    assert.ok(empty)
    assert.equal(empty.articles, 0)
    assert.equal(empty.descendantArticles, 0)
    assert.equal(empty.aggregate, false)
    assert.equal(empty.hasIndex, true)
  })

  ok('scanColumnStats + applyColumnConfig 与 scanColumns 结果一致（计数注入不改语义）', () => {
    const counts: Record<string, number> = {
      'tech/guide': 1,
      'tech/guide/deep': 1,
      'tech/dev': 1,
      'tech/product': 1
    }
    const stats = scanColumnStats(tmp, (dir) => counts[dir] ?? 0)
    assert.deepEqual(applyColumnConfig(stats, config), scanColumns(tmp, config))
  })

  ok('applyColumnConfig 只叠加中文名 / autoList，不改变结构统计', () => {
    const stats = scanColumnStats(tmp, (dir) => (dir === 'tech/dev' ? 1 : 0))
    const merged = applyColumnConfig(stats, {
      columns: { 'tech/dev': { label: '开发实践', autoList: false } }
    })
    const dev = merged.find((c) => c.dir === 'tech/dev')!
    assert.equal(dev.label, '开发实践')
    assert.equal(dev.autoList, false)
    const { label: _label, autoList: _autoList, ...structure } = dev
    assert.deepEqual(structure, stats.find((s) => s.dir === 'tech/dev'))
  })

  console.log('[columns] scanColumnArticleGroups：按直接子栏目分组')

  const techGroups = scanColumnArticleGroups(tmp, 'tech')
  ok('父栏目按 dev / guide / product 分成三组，不包含空的直属组', () => {
    assert.deepEqual(
      techGroups.map((g) => g.dir),
      ['tech/dev', 'tech/guide', 'tech/product']
    )
  })

  ok('子栏目分组包含整棵子树的文章，并按 date 倒序', () => {
    const guideGroup = techGroups.find((g) => g.dir === 'tech/guide')!
    assert.deepEqual(
      guideGroup.articles.map((a) => a.route),
      ['tech/guide/a', 'tech/guide/deep/b']
    )
  })

  ok('叶子子栏目仍有自己的直属组 + 更深子栏目组', () => {
    const groups = scanColumnArticleGroups(tmp, 'tech/guide')
    assert.deepEqual(
      groups.map((g) => g.dir),
      ['tech/guide', 'tech/guide/deep']
    )
  })

  console.log('[columns] buildIndexContent：分组渲染与标记区块')

  const labeledGroups = techGroups.map((g) => ({
    ...g,
    label:
      g.dir === 'tech/guide'
        ? '规范与指南'
        : g.dir === 'tech/dev'
          ? '开发实践'
          : '产品'
  }))
  const flat = labeledGroups.flatMap((g) => g.articles)

  const created = buildIndexContent(null, 'tech', flat, {
    groups: labeledGroups,
    title: '技术'
  })

  ok('新建父栏目页使用中文标题与分组列表，并带 frontmatter description', () => {
    assert.ok(created.startsWith('# 技术'))
    assert.ok(created.includes('### 规范与指南'))
    assert.ok(created.includes('### 开发实践'))
    assert.ok(created.includes('- [A](/tech/guide/a) —— A 的一句话说明'))
    assert.ok(created.includes('- [B](/tech/guide/deep/b)'))
  })

  ok('分组列表内的链接都能被 listBlockLinks 识别', () => {
    assert.deepEqual([...listBlockLinks(created)].sort(), [
      '/tech/dev/c',
      '/tech/guide/a',
      '/tech/guide/deep/b',
      '/tech/product/d'
    ])
  })

  const existing = '# 技术\n\n手写介绍\n\n<!-- studio:article-list:start -->\n- [旧](/tech/old)\n<!-- studio:article-list:end -->\n\n尾部内容\n'
  const updated = buildIndexContent(existing, 'tech', flat, { groups: labeledGroups })
  ok('更新已有区块时保留区块外内容', () => {
    assert.ok(updated.startsWith('# 技术\n\n手写介绍\n\n'))
    assert.ok(updated.endsWith('\n\n尾部内容\n'))
    assert.equal(updated.includes('/tech/old'), false)
    assert.ok(updated.includes('### 规范与指南'))
  })

  const leafGroups = scanColumnArticleGroups(tmp, 'tech/dev')
  const leafContent = buildIndexContent(null, 'tech/dev', leafGroups.flatMap((g) => g.articles), {
    groups: leafGroups
  })
  ok('叶子栏目只有直属组时保持平铺，不额外加「本栏目」标题', () => {
    assert.equal(leafContent.includes('本栏目'), false)
    assert.equal(leafContent.includes('- [C](/tech/dev/c)'), true)
  })

  console.log('[columns] joinColumnDir / COLUMN_SLUG_RE：新建栏目的上级目录拼接')

  ok('没有上级 → 顶级栏目，空串与 undefined 等价', () => {
    assert.equal(joinColumnDir(undefined, 'news'), 'news')
    assert.equal(joinColumnDir('', 'news'), 'news')
    assert.equal(joinColumnDir('/', 'news'), 'news')
  })

  ok('有上级 → parent/slug，首尾斜杠与反斜杠都归一', () => {
    assert.equal(joinColumnDir('tech', 'guide'), 'tech/guide')
    assert.equal(joinColumnDir('/tech/', '/guide/'), 'tech/guide')
    assert.equal(joinColumnDir('tech\\guide', 'deep'), 'tech/guide/deep')
  })

  ok('目录名规则：接受小写/数字/连字符，拒绝大写、下划线、斜杠、中文与边缘连字符', () => {
    for (const good of ['news', 'my-post-2', 'a1']) assert.equal(COLUMN_SLUG_RE.test(good), true, good)
    for (const bad of ['News', 'my_post', 'a/b', '中文', '-x', 'x-', '']) {
      assert.equal(COLUMN_SLUG_RE.test(bad), false, bad)
    }
  })

  console.log('[columns] 下拉层级：文章栏目与上级栏目都按父级/子级缩进')

  ok('columnDepth / MAX_COLUMN_DEPTH：根 0，顶级 1，三级 3', () => {
    assert.equal(MAX_COLUMN_DEPTH, 3)
    assert.equal(columnDepth(''), 0)
    assert.equal(columnDepth('/guide/'), 1)
    assert.equal(columnDepth('guide/a'), 2)
    assert.equal(columnDepth('guide/a/b'), 3)
  })

  const pages = [
    {
      name: 'tech',
      route: 'tech',
      type: 'dir',
      children: [
        { name: 'index', route: 'tech/index', type: 'file' },
        {
          name: 'guide',
          route: 'tech/guide',
          type: 'dir',
          children: [
            { name: 'a', route: 'tech/guide/a', type: 'file' },
            {
              name: 'deep',
              route: 'tech/guide/deep',
              type: 'dir',
              children: [{ name: 'b', route: 'tech/guide/deep/b', type: 'file' }]
            }
          ]
        }
      ]
    }
  ] as PageNode[]

  ok('columnOptions：嵌套栏目带全角缩进与深度，父级仍可单独选择', () => {
    const opts = columnOptions(pages, { 'tech/guide': { label: '规范与指南' } })
    assert.deepEqual(
      opts.map((o) => ({ value: o.value, depth: o.depth })),
      [
        { value: '', depth: 0 },
        { value: 'tech', depth: 0 },
        { value: 'tech/guide', depth: 1 },
        { value: 'tech/guide/deep', depth: 2 }
      ]
    )
    assert.equal(opts.find((o) => o.value === 'tech/guide')!.label, '　└ 规范与指南（/tech/guide）')
    assert.equal(opts.find((o) => o.value === 'tech/guide/deep')!.label, '　　└ /tech/guide/deep')
  })

  const makeCol = (dir: string, label: string | null): ColumnEntry => ({
    dir,
    label,
    articles: 1,
    descendantArticles: 0,
    aggregate: false,
    hasIndex: true,
    autoList: true
  })

  ok('columnParentOptions：根目录 + 栏目树，三级目录不再作为上级候选', () => {
    const opts = columnParentOptions(
      [
        makeCol('tech', '技术'),
        makeCol('tech/dev', null),
        makeCol('tech/guide', '规范与指南'),
        makeCol('tech/guide/deep', null)
      ],
      {}
    )
    assert.deepEqual(
      opts.map((o) => ({ value: o.value, depth: o.depth })),
      [
        { value: '', depth: 0 },
        { value: 'tech', depth: 0 },
        { value: 'tech/dev', depth: 1 },
        { value: 'tech/guide', depth: 1 }
      ]
    )
    assert.equal(opts.find((o) => o.value === 'tech/dev')!.label, '　└ dev（/tech/dev/）')
    assert.equal(opts.some((o) => o.value === 'tech/guide/deep'), false)
  })

  ok('columnParentOptions：纯分组目录也作为可选的上级（组头）', () => {
    const opts = columnParentOptions([makeCol('tech/dev', null)], { tech: { label: '技术' } })
    const group = opts.find((o) => o.value === 'tech')!
    assert.equal(group.kind, 'group')
    assert.equal(group.label, '📁 技术（/tech/）')
    assert.equal(group.depth, 0)
  })

  console.log('[columns] createColumnLabelResolver：最长前缀命中文名，回退规则显式')

  ok('子目录文章命中最近的已配置父栏目中文名；根目录与未配置目录按 fallback', () => {
    const full = createColumnLabelResolver(
      { tech: { label: '技术' }, 'tech/guide': { label: '规范与指南' } },
      'full'
    )
    assert.equal(full(''), '（根目录）')
    assert.equal(full('/tech/'), '技术')
    assert.equal(full('tech/guide/deep'), '规范与指南')
    assert.equal(full('other/a'), 'other/a')

    const leaf = createColumnLabelResolver(undefined, 'leaf')
    assert.equal(leaf('other/a'), 'a')
  })

  console.log('[columns] 栏目页自动列表：autoList 开关与父级聚合页逐级更新')

  ok('ancestorColumnDirs：由深到浅，不含自身与根目录', () => {
    assert.deepEqual(ancestorColumnDirs('tech/guide/deep'), ['tech/guide', 'tech'])
    assert.deepEqual(ancestorColumnDirs('tech'), [])
    assert.deepEqual(ancestorColumnDirs('/tech/guide/'), ['tech'])
  })

  ok('columnAutoList：缺省开启，只有显式 false 才关闭', () => {
    assert.equal(columnAutoList(undefined, 'tech/guide'), true)
    assert.equal(columnAutoList({ 'tech/guide': { label: '指南' } }, 'tech/guide'), true)
    assert.equal(columnAutoList({ 'tech/guide': { label: '指南', autoList: true } }, 'tech/guide'), true)
    assert.equal(columnAutoList({ 'tech/guide': { label: '指南', autoList: false } }, 'tech/guide'), false)
  })

  const markerBlock = (lines: string): string =>
    `# 标题\n\n<!-- studio:article-list:start -->\n${lines}\n<!-- studio:article-list:end -->\n`

  write('tech/index.md', '# 技术\n')
  write('tech/guide/index.md', '# 指南\n')

  const planAppend = planColumnIndexWrites({
    srcDirAbs: tmp,
    dir: 'tech/guide',
    columns: config.columns,
    allowAppendWithoutMarker: true
  })

  ok('发布流：目标页无标记时允许追加，父栏目无标记则安全跳过', () => {
    assert.equal(planAppend.writes.length, 1)
    const target = planAppend.writes[0]
    assert.equal(target.kind, 'target')
    assert.equal(target.created, false)
    assert.equal(target.requiresMarker, true)
    assert.ok(target.after.includes('/tech/guide/a'))
    assert.ok(target.after.includes('/tech/guide/deep/b'))
    assert.ok(planAppend.skipped.some((s) => s.dir === 'tech' && s.reason === 'no-marker'))
  })

  const planDisabled = planColumnIndexWrites({
    srcDirAbs: tmp,
    dir: 'tech/guide',
    columns: { ...config.columns, 'tech/guide': { label: '规范与指南', autoList: false } },
    allowAppendWithoutMarker: true
  })

  ok('关闭 autoList：目标栏目页完全跳过，不创建也不追加', () => {
    assert.equal(planDisabled.writes.length, 0)
    assert.ok(planDisabled.skipped.some((s) => s.dir === 'tech/guide' && s.reason === 'disabled'))
  })

  write('tech/index.md', markerBlock('- [旧](/tech/old)'))
  write('tech/guide/index.md', markerBlock('- [A](/tech/guide/a)'))

  const planAncestors = planColumnIndexWrites({
    srcDirAbs: tmp,
    dir: 'tech/guide',
    columns: config.columns,
    allowAppendWithoutMarker: true
  })

  ok('发布子栏目文章：目标页与父栏目聚合页同时进入写入计划', () => {
    const target = planAncestors.writes.find((w) => w.kind === 'target')
    const parent = planAncestors.writes.find((w) => w.kind === 'ancestor' && w.dir === 'tech')
    assert.ok(target?.changed)
    assert.ok(parent?.changed)
    assert.ok(parent!.after.includes('/tech/guide/a'))
    assert.ok(parent!.after.includes('/tech/guide/deep/b'))
    assert.ok(parent!.after.includes('/tech/dev/c'))
    assert.ok(!parent!.after.includes('/tech/old'))
  })

  write('tech/guide/index.md', '# 指南\n')
  const planSync = planColumnIndexWrites({
    srcDirAbs: tmp,
    dir: 'tech/guide',
    columns: config.columns,
    allowAppendWithoutMarker: false
  })

  ok('同步流：目标页无标记时绝不追加（需先加标记）', () => {
    assert.equal(planSync.writes.some((w) => w.kind === 'target'), false)
    assert.ok(planSync.skipped.some((s) => s.dir === 'tech/guide' && s.reason === 'no-marker'))
  })

  console.log('[columns] ContentManager.columnStats：共享索引与变更失效')

  const content = new ContentManager(new FileManager(tmp))
  const statsDev = content.columnStats().find((c) => c.dir === 'tech/dev')!
  ok('冷启动直接复用文章索引给出栏目计数（不额外解析文章）', () => {
    assert.equal(statsDev.articles, 1)
    assert.equal(statsDev.hasIndex, false)
  })

  ok('文章列表收录栏目页 index.md（isColumnPage），排除根目录首页', () => {
    const posts = content.listPosts()
    const paths = posts.map((p) => p.relPath)
    assert.equal(paths.includes('index.md'), false)
    const guidePage = posts.find((p) => p.relPath === 'tech/guide/index.md')
    assert.ok(guidePage, JSON.stringify(paths))
    assert.equal(guidePage!.isColumnPage, true)
    assert.equal(guidePage!.title, '指南')
    assert.equal(posts.find((p) => p.relPath === 'tech/guide/a.md')?.isColumnPage, false)
  })

  write('tech/dev/c.md', '---\ntitle: C\ndraft: true\n---\n# C\n')
  content.markPostPathChanged('tech/dev/c.md', 'change')
  const statsDevAfter = content.columnStats().find((c) => c.dir === 'tech/dev')!
  ok('文章改为 draft 后，脏路径通知会让栏目计数失效并刷新', () => {
    assert.equal(statsDevAfter.articles, 0)
  })

  const statsTechIndex = content.columnStats().find((c) => c.dir === 'tech')!
  fs.rmSync(path.join(tmp, 'tech/index.md'), { force: true })
  content.invalidateColumnStats()
  const statsTechNoIndex = content.columnStats().find((c) => c.dir === 'tech')!
  ok('栏目页删除后 invalidateColumnStats 能刷新 hasIndex', () => {
    assert.equal(statsTechIndex.hasIndex, true)
    assert.equal(statsTechNoIndex.hasIndex, false)
  })
  ok('栏目页 index.md 不计入栏目直属文章数', () => {
    assert.equal(statsTechIndex.articles, 0)
  })
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(`[columns] ${passed} 项通过`)
