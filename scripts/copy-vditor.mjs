/**
 * 把 node_modules/vditor/dist 拷贝到前端 public/vditor/dist，实现懒加载资源自托管。
 * Vditor 运行时会从 `${CDN}/dist/js/...` 拉取 lute / i18n / katex / mermaid / highlight.js 等，
 * 本地工具（127.0.0.1）不能依赖公网 CDN，故 build:client 与 dev:client 前都会执行本脚本。
 *
 * 体积控制（影响 npx 冷启动与 npm 包体积）：
 * - 排除用不到的渲染器（文档中不含对应代码块时 Vditor 不会请求它们）
 * - 排除 mermaid（~3.4MB）与 katex（~1.3MB）：VitePress 默认也不渲染这两者，
 *   只在预览里出现对应代码块/公式时才请求；本地缺失时服务端会 302 到 unpkg 兜底，
 *   联网无感、离线仅这两个可选渲染器降级
 * - 排除主包与类型声明（应用侧走 `import Vditor from 'vditor'` 由 Vite 打包，
 *   public 下的 index.js / index.min.js / method.js 运行时根本不会被请求）
 *
 * 同时写出 vditor/VERSION，供服务端拼接 CDN 回退地址。
 */
import { cpSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = path.join(pkgRoot, 'node_modules', 'vditor', 'dist')
const dest = path.join(pkgRoot, 'src', 'client', 'public', 'vditor', 'dist')

const EXCLUDE = [
  'ts',
  'types',
  'js/mathjax',
  'js/abcjs',
  'js/echarts',
  'js/flowchart.js',
  'js/graphviz',
  'js/markmap',
  'js/plantuml',
  'js/smiles-drawer',
  'js/wavedrom',
  'js/highlight.js/styles/base16',
  // 可选渲染器：按需加载，不进 npm 包
  'js/mermaid',
  'js/katex',
  // 主包 / 类型声明：运行时不会被请求
  'index.js',
  'index.min.js',
  'method.js',
  'index.d.ts',
  'method.d.ts'
]

rmSync(dest, { recursive: true, force: true })
cpSync(src, dest, {
  recursive: true,
  filter(s) {
    const rel = path.relative(src, s).replace(/\\/g, '/')
    return !EXCLUDE.some((e) => rel === e || rel.startsWith(e + '/'))
  }
})

const vditorPkg = JSON.parse(readFileSync(path.join(pkgRoot, 'node_modules', 'vditor', 'package.json'), 'utf-8'))
writeFileSync(path.join(pkgRoot, 'src', 'client', 'public', 'vditor', 'VERSION'), `${vditorPkg.version}\n`, 'utf-8')

console.log(
  `[copy-vditor] 已拷贝 vditor@${vditorPkg.version} 资源到 src/client/public/vditor/dist（已排除 mermaid/katex 等可选渲染器）`
)
