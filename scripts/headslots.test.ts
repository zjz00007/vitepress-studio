import {
  slotOf,
  partition,
  replaceSlot,
  serializeScripts,
  parseScriptSnippets,
  serializeJsonLd,
  parseJsonLd,
  detectTrackingIds,
  replaceTrackingId,
  rebaseShareUrls,
  withBase,
  toAbsolute
} from '../src/client/src/lib/headSlots'
import { stripEmptyDescriptionMeta } from '../src/server/studioConfig'
import type { HeadConfig } from '../src/shared/types'

let failed = 0
function eq(label: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a === b) console.log(`  ok   ${label}`)
  else {
    failed++
    console.log(`  FAIL ${label}\n       actual  = ${a}\n       expected= ${b}`)
  }
}

console.log('1) 槽位归属')
eq('link rel=icon', slotOf(['link', { rel: 'icon', href: '/favicon.ico' }]), 'favicon')
eq('link rel=apple-touch-icon', slotOf(['link', { rel: 'apple-touch-icon', href: '/a.png' }]), 'favicon')
eq('og:image 托管', slotOf(['meta', { property: 'og:image', content: 'x' }]), 'share')
eq('twitter:card 托管', slotOf(['meta', { name: 'twitter:card', content: 'summary' }]), 'share')
eq('og:title 落 other', slotOf(['meta', { property: 'og:title', content: 'x' }]), 'other')
eq('og:url 落 other', slotOf(['meta', { property: 'og:url', content: 'x' }]), 'other')
eq('meta keywords 独立槽位', slotOf(['meta', { name: 'keywords', content: '' }]), 'keywords')
eq('script 归 script', slotOf(['script', {}, 'x()']), 'script')

console.log('2) 砍掉站长验证卡片后，已有条目自动落进 other（不丢数据）')
eq('verify → other', slotOf(['meta', { name: 'google-site-verification', content: 'abc' }]), 'other')

console.log('3) script 文本往返')
const gtag: HeadConfig[] = [
  ['script', { src: 'https://www.googletagmanager.com/gtag/js?id=G-ABC123', async: 'async' }],
  ['script', {}, "window.dataLayer=[];\ngtag('config', 'G-ABC123');"]
]
const text = serializeScripts(gtag)
eq(
  '序列化',
  text,
  '<script src="https://www.googletagmanager.com/gtag/js?id=G-ABC123" async></script>\n<script>window.dataLayer=[];\ngtag(\'config\', \'G-ABC123\');</script>'
)
eq('往返一致', serializeScripts(parseScriptSnippets(text)), text)

console.log('4) 跟踪 ID 识别与同步替换')
eq('识别 gtag', detectTrackingIds(text).gtag, ['G-ABC123'])
eq('识别 baidu', detectTrackingIds('hm.baidu.com/hm.js?f8e2d1').baidu, ['f8e2d1'])
const replaced = replaceTrackingId(text, 'gtag', 'G-ABC123', 'G-XYZ789')
eq('加载器已改', replaced.includes('gtag/js?id=G-XYZ789'), true)
eq('配置已改', replaced.includes("gtag('config', 'G-XYZ789')"), true)
eq('无残留旧 ID', replaced.includes('G-ABC123'), false)

console.log('5) 站点网址改写分享地址')
const head: HeadConfig[] = [
  ['meta', { property: 'og:image', content: 'https://old.com/images/og.png' }],
  ['meta', { name: 'twitter:image', content: 'https://old.com/images/og.png' }],
  ['meta', { property: 'og:title', content: 'keep' }],
  ['link', { rel: 'icon', href: '/favicon.ico' }]
]
const rebased = rebaseShareUrls(head, 'https://old.com', 'https://new.com')
eq('og:image 换域名', rebased[0][1].content, 'https://new.com/images/og.png')
eq('twitter:image 换域名', rebased[1][1].content, 'https://new.com/images/og.png')
eq('og:title 不动', rebased[2], ['meta', { property: 'og:title', content: 'keep' }])
eq('link 不动', rebased[3], ['link', { rel: 'icon', href: '/favicon.ico' }])
eq(
  '首次填域名补绝对地址',
  rebaseShareUrls([['meta', { property: 'og:image', content: '/images/og.png' }]], '', 'https://new.com')[0][1].content,
  'https://new.com/images/og.png'
)

console.log('6) 槽位替换只动自己的条目')
const mixed: HeadConfig[] = [
  ['meta', { name: 'keywords', content: 'k' }],
  ['link', { rel: 'icon', href: '/old.ico' }],
  ['meta', { property: 'og:title', content: 't' }]
]
eq('换 favicon 不碰 other', replaceSlot(mixed, 'favicon', [['link', { rel: 'icon', href: '/new.ico' }]]), [
  ['meta', { name: 'keywords', content: 'k' }],
  ['link', { rel: 'icon', href: '/new.ico' }],
  ['meta', { property: 'og:title', content: 't' }]
])
eq(
  '分区计数',
  Object.fromEntries(Object.entries(partition(mixed)).map(([k, v]) => [k, v.length])),
  { favicon: 1, share: 0, script: 0, jsonld: 0, keywords: 1, other: 1 }
)

console.log('7) 路径工具')
eq('withBase 补前缀', withBase('/images/a.png', '/docs/'), '/docs/images/a.png')
eq('withBase 已含前缀', withBase('/docs/a.png', '/docs/'), '/docs/a.png')
eq('toAbsolute 无域名原样', toAbsolute('/a.png', ''), '/a.png')
eq('toAbsolute 拼域名', toAbsolute('/a.png', 'https://x.com'), 'https://x.com/a.png')

console.log('8) JSON-LD 独立槽位（结构化数据 ≠ 统计脚本）')
const LD = '{"@context":"https://schema.org","@type":"Organization"}'
const ldEntry: HeadConfig = ['script', { type: 'application/ld+json' }, LD]
eq('JSON-LD 归 jsonld', slotOf(ldEntry), 'jsonld')
eq('普通 script 仍归 script', slotOf(['script', {}, 'gtag()']), 'script')
eq(
  'type 大小写不敏感',
  slotOf(['script', { type: 'Application/LD+JSON' }, LD]),
  'jsonld'
)
eq(
  'partition 把两者分开',
  [partition([ldEntry, ['script', {}, 'x()']]).jsonld.length, partition([ldEntry, ['script', {}, 'x()']]).script.length],
  [1, 1]
)

eq('多段顶层 JSON 切成两条', parseJsonLd('{"@type":"A"}\n{"@type":"B"}')?.length, 2)
eq(
  '字符串里的括号不被误切',
  parseJsonLd('{"@type":"WebPage","name":"a } b { c"}')?.length,
  1
)

// 存原文而不是重新序列化：否则一打开编辑器就冒出一堆「格式被改写」的假 diff
const ldText = '{\n  "@context": "https://schema.org",\n  "@type": "Organization"\n}'
eq('往返一致（存原文，不重新格式化）', serializeJsonLd(parseJsonLd(ldText) ?? []), ldText)

eq('空文本 → 空数组（清空是合法操作）', parseJsonLd('   '), [])
eq('半截括号 → null（调用方据此拒绝写入）', parseJsonLd('{"@type": "Organization"'), null)
eq('对象之间夹非 JSON 字符 → null（不静默丢弃）', parseJsonLd('{"a":1} oops {"b":2}'), null)
eq('顶层字符串不是 JSON-LD → null', parseJsonLd('"just a string"'), null)
eq('顶层数组元素必须是对象 → null', parseJsonLd('["a","b"]'), null)

const withLd: HeadConfig[] = [ldEntry, ['script', { src: 'https://x.com/a.js' }]]
eq(
  'serializeScripts 不再输出 JSON-LD',
  serializeScripts(withLd),
  '<script src="https://x.com/a.js"></script>'
)
eq(
  '换统计脚本不碰 JSON-LD（改 analytics 不能改坏结构化数据）',
  replaceSlot(withLd, 'script', [['script', {}, 'new()']]),
  [ldEntry, ['script', {}, 'new()']]
)

console.log('9) 空 meta description 落盘前清洗（否则顶掉 VitePress 自动生成的描述）')
const headWithEmpty: HeadConfig[] = [
  ['meta', { name: 'description', content: '' }],
  ['meta', { name: 'description', content: '   ' }],
  ['meta', { name: 'description', content: '有值，保留' }],
  ['meta', { name: 'keywords', content: '' }],
  ['link', { rel: 'icon', href: '/favicon.ico' }]
]
eq(
  '只丢空的 description，其余原样',
  stripEmptyDescriptionMeta(headWithEmpty),
  [
    ['meta', { name: 'description', content: '有值，保留' }],
    ['meta', { name: 'keywords', content: '' }],
    ['link', { rel: 'icon', href: '/favicon.ico' }]
  ]
)
eq('没有 description 时长度不变', stripEmptyDescriptionMeta([['meta', { name: 'keywords', content: 'x' }]]).length, 1)
eq(
  'og:description 不受影响（它由 transformHead 生成，不在 head 里）',
  stripEmptyDescriptionMeta([['meta', { property: 'og:description', content: '' }]]).length,
  1
)

console.log('10) og:image 附属标签随图托管（换图/清图必须一起变，否则留陈旧宽高）')
eq('width 归 share', slotOf(['meta', { property: 'og:image:width', content: '1200' }]), 'share')
eq('height 归 share', slotOf(['meta', { property: 'og:image:height', content: '630' }]), 'share')
eq('alt 归 share', slotOf(['meta', { property: 'og:image:alt', content: '站点标题' }]), 'share')
eq(
  '清图把附属标签一并移除',
  replaceSlot(
    [
      ['meta', { property: 'og:image', content: 'https://x.com/a.png' }],
      ['meta', { property: 'og:image:width', content: '1200' }],
      ['meta', { property: 'og:image:alt', content: '站点标题' }],
      ['meta', { name: 'og:site_name', content: 'keep' }]
    ],
    'share',
    []
  ),
  [['meta', { name: 'og:site_name', content: 'keep' }]]
)
eq(
  '分区计数含附属标签',
  partition([
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:type', content: 'website' }]
  ]).share.length,
  1
)

if (failed) {
  console.log(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
