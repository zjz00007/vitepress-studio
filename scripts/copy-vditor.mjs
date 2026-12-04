/**
 * 把 node_modules/vditor/dist 拷贝到前端 public/vditor/dist，实现懒加载资源自托管。
 * Vditor 运行时会从 `${CDN}/dist/js/...` 拉取 lute / i18n / katex / mermaid / highlight.js 等，
 * 本地工具（127.0.0.1）不能依赖公网 CDN，故 build:client 与 dev:client 前都会执行本脚本。
 * 已排除本项目用不到的渲染器（文档中不含对应代码块时 Vditor 不会请求它们）。
 */
import { cpSync, rmSync } from 'node:fs'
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
  'js/highlight.js/styles/base16'
]

rmSync(dest, { recursive: true, force: true })
cpSync(src, dest, {
  recursive: true,
  filter(s) {
    const rel = path.relative(src, s).replace(/\\/g, '/')
    return !EXCLUDE.some((e) => rel === e || rel.startsWith(e + '/'))
  }
})
console.log('[copy-vditor] 已拷贝 vditor 资源到 src/client/public/vditor/dist')
