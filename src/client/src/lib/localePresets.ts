import type { LocalSearchTranslations } from '../../../shared/types'

/**
 * VitePress 默认主题内置文案不会随 lang 翻译，这里按语言内置全套文案，
 * 选择语言时自动写入 themeConfig，用户只需保存，无需手动填写。
 *
 * 键支持分组：outline.* / docFooter.* / editLink.* / notFound.*
 * 抽到 lib/ 是为了让 SiteConfigView 只保留表单与流程，文案数据可单独审阅。
 */
export const localeTextPresets: Record<string, Record<string, string>> = {
  'zh-CN': {
    'outline.label': '页面导航',
    'docFooter.prev': '上一页',
    'docFooter.next': '下一页',
    'editLink.text': '在 GitHub 上编辑此页',
    'lastUpdated.text': '上次更新',
    darkModeSwitchLabel: '主题',
    lightModeSwitchTitle: '切换到浅色模式',
    darkModeSwitchTitle: '切换到深色模式',
    sidebarMenuLabel: '菜单',
    returnToTopLabel: '回到顶部',
    'notFound.title': '页面未找到',
    'notFound.quote': '但如果你不改变方向，继续寻找，也许最终会到达你想去的地方。',
    'notFound.linkLabel': '返回首页',
    'notFound.linkText': '带我回家'
  },
  'zh-TW': {
    'outline.label': '頁面導航',
    'docFooter.prev': '上一頁',
    'docFooter.next': '下一頁',
    'editLink.text': '在 GitHub 上編輯此頁',
    'lastUpdated.text': '上次更新',
    darkModeSwitchLabel: '主題',
    lightModeSwitchTitle: '切換到淺色模式',
    darkModeSwitchTitle: '切換到深色模式',
    sidebarMenuLabel: '選單',
    returnToTopLabel: '回到頂部',
    'notFound.title': '頁面未找到',
    'notFound.quote': '但如果你不改變方向，繼續尋找，也許最終會到達你想去的地方。',
    'notFound.linkLabel': '返回首頁',
    'notFound.linkText': '帶我回家'
  },
  en: {
    'outline.label': 'On this page',
    'docFooter.prev': 'Previous page',
    'docFooter.next': 'Next page',
    'editLink.text': 'Edit this page',
    'lastUpdated.text': 'Last updated',
    darkModeSwitchLabel: 'Theme',
    lightModeSwitchTitle: 'Switch to light theme',
    darkModeSwitchTitle: 'Switch to dark theme',
    sidebarMenuLabel: 'Menu',
    returnToTopLabel: 'Return to top',
    'notFound.title': 'PAGE NOT FOUND',
    'notFound.quote': "But if you don't change your direction, and if you keep looking, you may end up where you are heading.",
    'notFound.linkLabel': 'go to home',
    'notFound.linkText': 'Take me home'
  }
}

/** 本地搜索文案预设；localeIndex 单语言站点固定为 root */
export const searchTextPresets: Record<string, LocalSearchTranslations> = {
  'zh-CN': {
    button: { buttonText: '搜索', buttonAriaLabel: '搜索' },
    modal: {
      displayDetails: '显示详细列表',
      resetButtonTitle: '重置搜索',
      backButtonTitle: '关闭搜索',
      noResultsText: '没有找到相关结果',
      footer: {
        selectText: '选择',
        selectKeyAriaLabel: '回车键',
        navigateText: '切换',
        navigateUpKeyAriaLabel: '上方向键',
        navigateDownKeyAriaLabel: '下方向键',
        closeText: '关闭',
        closeKeyAriaLabel: 'Esc 键'
      }
    }
  },
  'zh-TW': {
    button: { buttonText: '搜尋', buttonAriaLabel: '搜尋' },
    modal: {
      displayDetails: '顯示詳細清單',
      resetButtonTitle: '重設搜尋',
      backButtonTitle: '關閉搜尋',
      noResultsText: '沒有找到相關結果',
      footer: {
        selectText: '選擇',
        selectKeyAriaLabel: 'Enter 鍵',
        navigateText: '切換',
        navigateUpKeyAriaLabel: '上方向鍵',
        navigateDownKeyAriaLabel: '下方向鍵',
        closeText: '關閉',
        closeKeyAriaLabel: 'Esc 鍵'
      }
    }
  },
  en: {
    button: { buttonText: 'Search', buttonAriaLabel: 'Search' },
    modal: {
      displayDetails: 'Display detailed list',
      resetButtonTitle: 'Reset search',
      backButtonTitle: 'Close search',
      noResultsText: 'No results for',
      footer: {
        selectText: 'to select',
        selectKeyAriaLabel: 'enter',
        navigateText: 'to navigate',
        navigateUpKeyAriaLabel: 'up arrow',
        navigateDownKeyAriaLabel: 'down arrow',
        closeText: 'to close',
        closeKeyAriaLabel: 'escape'
      }
    }
  }
}

export const langLabels: Record<string, string> = { 'zh-CN': '简体中文', 'zh-TW': '繁体中文', en: '英文' }

/** 递归合并搜索文案；onlyEmpty=true 时只补空白项 */
export function mergeTranslations(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  onlyEmpty: boolean
): boolean {
  let changed = false
  for (const [k, v] of Object.entries(source)) {
    const cur = target[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!cur || typeof cur !== 'object') target[k] = {}
      if (mergeTranslations(target[k] as Record<string, unknown>, v as Record<string, unknown>, onlyEmpty)) changed = true
    } else if (onlyEmpty ? !cur : cur !== v) {
      target[k] = v
      changed = true
    }
  }
  return changed
}
