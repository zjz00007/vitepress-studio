/**
 * autosidebar.ts 单元测试：mergeAddOnly 的「归属 + 排序」。
 * 覆盖 P2-9（分组按 text 匹配，中英文标签永远对不上 → 每次新增文章裂出英文重复组）、
 * 平铺栏目叶子落到分组外面、新条目按 date 倒序插入（对齐原站 buildTechSidebar）、
 * 以及 /tools/index ≡ /tools/ 的同页去重。跑法：npm test
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildColumnSidebar, countNewLinks, createDateResolver, generateSidebar, mergeAddOnly, mergesIntoByDir, normRoute, resolveSidebarPrefix } from '../src/server/autosidebar.js'
import type { SidebarItem } from '../src/shared/types.js'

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

/** 取某分组的文本（用于断言没有裂出重复组） */
function groupTexts(items: SidebarItem[]): string[] {
  return items.filter((i) => i.items).map((i) => i.text)
}

function findGroup(items: SidebarItem[], text: string): SidebarItem {
  const g = items.find((i) => i.text === text && i.items)
  assert.ok(g, `找不到分组 ${text}`)
  return g
}

console.log('[autosidebar] normRoute：同页归一')

ok('/tools/index ≡ /tools/ ≡ /tools', () => {
  assert.equal(normRoute('/tools/index'), '/tools')
  assert.equal(normRoute('/tools/'), '/tools')
  assert.equal(normRoute('/tools'), '/tools')
  assert.equal(normRoute('/'), '/')
  assert.equal(normRoute('/tech/guide/foo'), '/tech/guide/foo')
  assert.equal(normRoute('/tech/guide/foo#sec'), '/tech/guide/foo')
  assert.equal(normRoute('https://i.sssi.cn'), 'https://i.sssi.cn')
})

console.log('[autosidebar] mergeAddOnly：分组按目录归属（P2-9）')

const techExisting: SidebarItem[] = [
  {
    text: '规范与指南',
    collapsed: false,
    items: [
      { text: '旧文一', link: '/tech/guide/old-1' },
      { text: '旧文二', link: '/tech/guide/old-2' }
    ]
  },
  {
    text: '开发实践',
    collapsed: false,
    items: [{ text: '实践一', link: '/tech/dev/p1' }]
  }
]

/** 模拟 generateSidebar 产出：text 是目录名（英文），不是中文栏目名 */
const techGenerated: SidebarItem[] = [
  {
    text: 'guide',
    items: [
      { text: '旧文一', link: '/tech/guide/old-1' },
      { text: '新文', link: '/tech/guide/brand-new' }
    ]
  },
  { text: 'dev', items: [{ text: '实践一', link: '/tech/dev/p1' }] }
]

ok('中文组 + 英文目录名 → 并入已有中文组，不裂出英文重复组', () => {
  const merged = mergeAddOnly(techExisting, techGenerated)
  assert.deepEqual(groupTexts(merged), ['规范与指南', '开发实践'])
  assert.deepEqual(findGroup(merged, '规范与指南').items!.map((i) => i.link), [
    '/tech/guide/old-1',
    '/tech/guide/old-2',
    '/tech/guide/brand-new'
  ])
  assert.equal(findGroup(merged, '开发实践').items!.length, 1)
})

ok('已有条目顺序与内容完全不动（只增不删）', () => {
  const merged = mergeAddOnly(techExisting, techGenerated)
  assert.deepEqual(findGroup(merged, '规范与指南').items!.slice(0, 2), techExisting[0].items!.slice(0, 2))
  assert.deepEqual(merged.map((i) => i.text), techExisting.map((i) => i.text))
})

ok('generated 缺少已有条目时不产生任何移除', () => {
  const partial: SidebarItem[] = [{ text: 'guide', items: [{ text: '新文', link: '/tech/guide/only-new' }] }]
  const merged = mergeAddOnly(techExisting, partial)
  assert.equal(findGroup(merged, '规范与指南').items!.length, 3)
  assert.equal(findGroup(merged, '开发实践').items!.length, 1)
  assert.deepEqual(groupTexts(merged), ['规范与指南', '开发实践'])
})

ok('countNewLinks 与实际新增数一致', () => {
  assert.equal(countNewLinks(techExisting, techGenerated), 1)
  assert.equal(mergeAddOnly(techExisting, techGenerated).flatMap((g) => g.items ?? []).length, 4)
})

console.log('[autosidebar] mergeAddOnly：平铺栏目叶子归入已有分组')

const solutionsExisting: SidebarItem[] = [
  {
    text: '解决方案',
    collapsed: false,
    items: [
      { text: '小程序商城系统', link: '/solutions/mall' },
      { text: '会员管理系统', link: '/solutions/membership' }
    ]
  }
]
/** scopeDir=solutions 时 generateSidebar 产出的是平铺链接（目录下没有子目录） */
const solutionsGenerated: SidebarItem[] = [
  { text: '小程序商城系统', link: '/solutions/mall' },
  { text: '新解决方案', link: '/solutions/brand-new' }
]

ok('平铺生成的新叶子进组，不落到顶层成为孤立条目', () => {
  const merged = mergeAddOnly(solutionsExisting, solutionsGenerated)
  assert.equal(merged.length, 1, '顶层应当仍然只有一个分组')
  assert.deepEqual(merged[0].items!.map((i) => i.link), ['/solutions/mall', '/solutions/membership', '/solutions/brand-new'])
})

ok('根级页面（linkDir 为空）仍按原行为落到顶层', () => {
  const existing: SidebarItem[] = [{ text: '公司信息', items: [{ text: '关于我们', link: '/about' }] }]
  const generated: SidebarItem[] = [{ text: '团队', link: '/team' }]
  const merged = mergeAddOnly(existing, generated)
  assert.equal(merged.length, 2)
  assert.equal(merged[1].link, '/team')
})

console.log('[autosidebar] mergeAddOnly：新条目按 date 倒序插入')

const dates: Record<string, string> = {
  '/tech/guide/new-2026': '2026-06-01',
  '/tech/guide/y-2026': '2026-01-01',
  '/tech/guide/x-2025': '2025-01-01',
  '/tech/guide/old-2024': '2024-01-01',
  '/tech/guide/nodate': ''
}
const dateOf = (link: string): string => dates[link] ?? ''
const datedExisting: SidebarItem[] = [
  {
    text: '规范与指南',
    items: [
      { text: 'y-2026', link: '/tech/guide/y-2026' },
      { text: 'x-2025', link: '/tech/guide/x-2025' }
    ]
  }
]

ok('更新的文章插到组首（对齐原站 date 倒序）', () => {
  const merged = mergeAddOnly(datedExisting, [{ text: 'guide', items: [{ text: 'new', link: '/tech/guide/new-2026' }] }], { dateOf })
  assert.deepEqual(findGroup(merged, '规范与指南').items!.map((i) => i.link), [
    '/tech/guide/new-2026',
    '/tech/guide/y-2026',
    '/tech/guide/x-2025'
  ])
})

ok('更早的文章插到正确位置，而不是一律追加到末尾', () => {
  const merged = mergeAddOnly(datedExisting, [{ text: 'guide', items: [{ text: 'old', link: '/tech/guide/old-2024' }] }], { dateOf })
  assert.deepEqual(findGroup(merged, '规范与指南').items!.map((i) => i.link), [
    '/tech/guide/y-2026',
    '/tech/guide/x-2025',
    '/tech/guide/old-2024'
  ])
})

ok('无日期的新条目仍追加到末尾（空串最小 → 排最后）', () => {
  const merged = mergeAddOnly(datedExisting, [{ text: 'guide', items: [{ text: 'nodate', link: '/tech/guide/nodate' }] }], { dateOf })
  assert.deepEqual(findGroup(merged, '规范与指南').items!.map((i) => i.link), [
    '/tech/guide/y-2026',
    '/tech/guide/x-2025',
    '/tech/guide/nodate'
  ])
})

ok('已有条目之间的相对顺序在插入后不变', () => {
  const merged = mergeAddOnly(
    datedExisting,
    [
      {
        text: 'guide',
        items: [
          { text: 'new', link: '/tech/guide/new-2026' },
          { text: 'old', link: '/tech/guide/old-2024' }
        ]
      }
    ],
    { dateOf }
  )
  const links = findGroup(merged, '规范与指南').items!.map((i) => i.link)
  assert.deepEqual(links, ['/tech/guide/new-2026', '/tech/guide/y-2026', '/tech/guide/x-2025', '/tech/guide/old-2024'])
})

ok('不传 dateOf 时退回追加到末尾（保持旧行为）', () => {
  const merged = mergeAddOnly(datedExisting, [{ text: 'guide', items: [{ text: 'new', link: '/tech/guide/new-2026' }] }])
  assert.deepEqual(findGroup(merged, '规范与指南').items!.map((i) => i.link), [
    '/tech/guide/y-2026',
    '/tech/guide/x-2025',
    '/tech/guide/new-2026'
  ])
})

ok('手写顺序的组（已有条目是日期升序）追加到末尾，不打乱人工排序', () => {
  const hand: SidebarItem[] = [
    { text: '解决方案', items: [{ text: 'A', link: '/solutions/a' }, { text: 'B', link: '/solutions/b' }] }
  ]
  const d = { '/solutions/a': '2024-01-01', '/solutions/b': '2026-11-13', '/solutions/new': '2027-01-01' }
  const merged = mergeAddOnly(hand, [{ text: 'zzz', items: [{ text: '新', link: '/solutions/new' }] }], {
    dateOf: (l) => d[l] ?? ''
  })
  assert.deepEqual(merged[0].items!.map((i) => i.link), ['/solutions/a', '/solutions/b', '/solutions/new'])
})

ok('只有 1 条有日期时判定不了排序约定，也追加到末尾', () => {
  const one: SidebarItem[] = [{ text: '工具推荐', items: [{ text: 'A', link: '/tools/a' }] }]
  const d = { '/tools/a': '2026-08-20', '/tools/new': '2027-01-01' }
  const merged = mergeAddOnly(one, [{ text: 'zzz', items: [{ text: '新', link: '/tools/new' }] }], { dateOf: (l) => d[l] ?? '' })
  assert.deepEqual(merged[0].items!.map((i) => i.link), ['/tools/a', '/tools/new'])
})

console.log('[autosidebar] mergeAddOnly：文字匹配兜底')

ok('目录归属不可用（组内全是根级链接）时仍按 text 匹配', () => {
  const existing: SidebarItem[] = [{ text: '公司信息', items: [{ text: '关于我们', link: '/about' }] }]
  const generated: SidebarItem[] = [{ text: '公司信息', items: [{ text: '关于我们', link: '/about' }, { text: '团队', link: '/team' }] }]
  const merged = mergeAddOnly(existing, generated)
  assert.equal(merged.length, 1)
  assert.deepEqual(merged[0].items!.map((i) => i.link), ['/about', '/team'])
})

console.log('[autosidebar] mergeAddOnly：同页去重')

ok('/tools/index 不会重复收录成已有 /tools/ 的新条目', () => {
  const existing: SidebarItem[] = [
    {
      text: '工具推荐',
      items: [
        { text: '在线工具推荐', link: '/tools/' },
        { text: '常用软件下载', link: '/tools/open-source-tools' }
      ]
    }
  ]
  const generated: SidebarItem[] = [
    { text: '在线工具推荐', link: '/tools/index' },
    { text: '常用软件下载', link: '/tools/open-source-tools' },
    { text: '新工具', link: '/tools/brand-new' }
  ]
  assert.equal(countNewLinks(existing, generated), 1)
  const merged = mergeAddOnly(existing, generated)
  assert.equal(merged.length, 1)
  assert.deepEqual(merged[0].items!.map((i) => i.link), ['/tools/', '/tools/open-source-tools', '/tools/brand-new'])
})

console.log('[autosidebar] mergesIntoByDir：「新分组」的统一判据')

{
  const existing: SidebarItem[] = [
    { text: '规范与指南', items: [{ text: '旧文', link: '/tech/guide/old' }] },
    {
      text: '技术',
      items: [
        { text: '索引', link: '/tech/index' },
        { text: '深文', link: '/tech/guide/deep' }
      ]
    },
    { text: '公司信息', items: [{ text: '关于', link: '/about' }] }
  ]

  ok('同目录 → 判为已有分组（applyColumnLabels 不改名，交给合并）', () => {
    assert.equal(
      mergesIntoByDir(existing, { text: 'guide', items: [{ text: '新文', link: '/tech/guide/new' }] }),
      true
    )
  })

  ok('新子目录 → 上层分组的目录是它的祖先，同样判为已有', () => {
    assert.equal(
      mergesIntoByDir(existing, { text: 'other', items: [{ text: '新文', link: '/tech/other/new' }] }),
      true
    )
  })

  ok('无关目录 → 判为新分组', () => {
    assert.equal(mergesIntoByDir(existing, { text: 'news', items: [{ text: '新文', link: '/news/x' }] }), false)
  })

  ok('只有根级链接（无目录标识）→ 判为新分组', () => {
    assert.equal(mergesIntoByDir(existing, { text: 'misc', items: [{ text: '关于', link: '/about-us' }] }), false)
  })

  ok('groupDirKey 按对象缓存：新对象重算，老对象结果不变', () => {
    const guideGroup: SidebarItem = { text: 'guide', items: [{ text: '新文', link: '/tech/guide/new' }] }
    assert.equal(mergesIntoByDir(existing, guideGroup), true)
    const otherGroup: SidebarItem = { ...guideGroup, items: [{ text: '别的', link: '/news/x' }] }
    assert.equal(mergesIntoByDir(existing, otherGroup), false)
    assert.equal(mergesIntoByDir(existing, guideGroup), true)
  })
}

console.log('[autosidebar] createDateResolver')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-autosidebar-'))
try {
  fs.writeFileSync(path.join(tmp, 'about.md'), '---\ndate: 2024-05-05\n---\n# 关于\n')
  fs.mkdirSync(path.join(tmp, 'tools'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'tools', 'index.md'), '---\ndate: 2023-03-03\n---\n# 工具\n')
  fs.mkdirSync(path.join(tmp, 'tech', 'guide'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'tech', 'guide', 'a.md'), '---\ndate: 2026-01-01\n---\n# A\n')
  fs.writeFileSync(path.join(tmp, 'no-date.md'), '# 没有日期\n')

  const resolve = createDateResolver(tmp)

  ok('按 frontmatter date 解析普通文章', () => {
    assert.equal(resolve('/about'), '2024-05-05')
    assert.equal(resolve('/tech/guide/a'), '2026-01-01')
  })

  ok('目录索引页（/tools/）解析到 tools/index.md', () => {
    assert.equal(resolve('/tools/'), '2023-03-03')
    assert.equal(resolve('/tools/index'), '2023-03-03')
  })

  ok('没有 date 与不存在的链接都返回空串', () => {
    assert.equal(resolve('/no-date'), '')
    assert.equal(resolve('/does/not/exist'), '')
    assert.equal(resolve('https://i.sssi.cn'), '')
  })

  ok('路径越界不读取根目录之外的文件', () => {
    assert.equal(resolve('/../../Windows/win.ini'), '')
    assert.equal(resolve('/..%2F..%2Fetc'), '')
  })

  ok('结果有缓存（同链接重复调用不再读盘）', () => {
    const before = resolve('/about')
    assert.equal(resolve('/about'), before)
  })
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('[autosidebar] generateSidebar：栏目首页不进侧边栏')

{
  const gtmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-studio-gen-'))
  try {
    fs.writeFileSync(path.join(gtmp, 'index.md'), '# 首页\n')
    fs.writeFileSync(path.join(gtmp, 'a.md'), '# 文章 A\n')
    fs.mkdirSync(path.join(gtmp, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(gtmp, 'sub', 'index.md'), '# 栏目页\n')
    fs.writeFileSync(path.join(gtmp, 'sub', 'b.md'), '# 文章 B\n')

    const rootScope = generateSidebar({ srcDirAbs: gtmp, scopeDir: '', sortRule: 'filename' })
    ok('整站范围跳过根 index.md（首页不是侧边栏条目）', () => {
      assert.equal(rootScope.some((i) => i.link === '/'), false, JSON.stringify(rootScope))
    })
    ok('整站范围收录普通文章与子目录', () => {
      assert.ok(rootScope.some((i) => i.link === '/a'), JSON.stringify(rootScope))
      assert.ok(rootScope.some((i) => i.items), JSON.stringify(rootScope))
    })

    const subScope = generateSidebar({ srcDirAbs: gtmp, scopeDir: 'sub', sortRule: 'filename' })
    ok('栏目范围跳过栏目首页 index.md，只留文章', () => {
      assert.deepEqual(subScope.map((i) => i.link), ['/sub/b'])
    })
  } finally {
    fs.rmSync(gtmp, { recursive: true, force: true })
  }
}

console.log('[autosidebar] 栏目发布/同步：侧边栏归属')

{
  ok('子栏目优先并入已有父级 /tech/', () => {
    assert.equal(resolveSidebarPrefix({ '/tech/': [], '/': [] }, 'tech/guide'), '/tech/')
  })
  ok('顶层新栏目使用自己的 /news/', () => {
    assert.equal(resolveSidebarPrefix({ '/tech/': [], '/': [] }, 'news'), '/news/')
  })
  ok('已有更具体的子栏目侧边栏时取最长匹配', () => {
    assert.equal(resolveSidebarPrefix({ '/tech/': [], '/tech/guide/': [] }, 'tech/guide'), '/tech/guide/')
  })
  ok('没有侧边栏配置时回退到 /dir/', () => {
    assert.equal(resolveSidebarPrefix(undefined, 'tech/guide'), '/tech/guide/')
    assert.equal(resolveSidebarPrefix([], 'tech/guide'), '/tech/guide/')
  })

  const generated = [{ text: '新文', link: '/tech/guide/brand-new' }]
  const wrapped = buildColumnSidebar('/tech/', 'tech/guide', generated, {
    'tech/guide': { label: '规范与指南' }
  })
  ok('并入父级时包成子栏目分组，并使用中文栏目名', () => {
    assert.equal(wrapped.length, 1)
    assert.equal(wrapped[0].text, '规范与指南')
    assert.deepEqual(wrapped[0].items, generated)
  })
  ok('分组被已有同目录分组吸收，不裂出重复组', () => {
    const merged = mergeAddOnly(techExisting, wrapped)
    assert.deepEqual(groupTexts(merged), ['规范与指南', '开发实践'])
    assert.ok(findGroup(merged, '规范与指南').items!.some((i) => i.link === '/tech/guide/brand-new'))
    assert.equal(merged.some((i) => i.link === '/tech/guide/brand-new'), false)
  })
  ok('栏目自己的 /dir/ 保持平铺，不额外包一层', () => {
    assert.deepEqual(buildColumnSidebar('/news/', 'news', generated), generated)
  })
}

console.log(`[autosidebar] ${passed} 项通过`)
