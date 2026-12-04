/// <reference types="vite/client" />

// .vue 文件的模块声明（Vite 客户端类型不含它，缺了 main.ts 的 import App 就报错）
declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, never>, Record<string, never>, unknown>
  export default component
}
