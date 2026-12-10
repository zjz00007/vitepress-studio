/**
 * 栏目目录路径纯函数（前后端共用）。
 *
 * 栏目目录就是「相对 srcDir 的 POSIX 路径」，二级栏目只是多一层 `parent/child`。
 * 目录名规则与路由稳定性绑定，前后端必须用同一份校验，避免只在某一侧放过非法值。
 */

/** 目录名规则：小写字母、数字、连字符，且不以连字符开头/结尾 */
export const COLUMN_SLUG_RE = /^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/

/**
 * 新建栏目的最大层级（目录段数）：1=顶级，2=二级，3=三级。
 * 已有更深目录仍会被扫描/展示/删除，只是不再允许继续向下新建。
 */
export const MAX_COLUMN_DEPTH = 3

/** 去掉首尾斜杠、统一反斜杠（空串表示根目录） */
export function normalizeColumnDir(dir: string | null | undefined): string {
  return (dir ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

/** 目录层级：根目录为 0，`guide` 为 1，`guide/a` 为 2…… */
export function columnDepth(dir: string | null | undefined): number {
  const clean = normalizeColumnDir(dir)
  return clean ? clean.split('/').length : 0
}

/**
 * 拼接栏目目录：parentDir 为空 = 顶级栏目，否则 `parent/slug`。
 * 只做路径拼接，合法性由调用方按段校验（slug 用 COLUMN_SLUG_RE，parent 校验目录是否存在）。
 */
export function joinColumnDir(parentDir: string | null | undefined, slug: string): string {
  const parent = normalizeColumnDir(parentDir)
  const child = normalizeColumnDir(slug)
  return parent ? `${parent}/${child}` : child
}
