import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import pkg from './package.json'

export default defineConfig({
  root: fileURLToPath(new URL('./src/client', import.meta.url)),
  plugins: [vue()],
  // 版本号构建期注入（客户端拿不到 package.json，运行时读会踩 fs.allow 限制）
  define: {
    __STUDIO_VERSION__: JSON.stringify(pkg.version)
  },
  build: {
    outDir: fileURLToPath(new URL('./dist/client', import.meta.url)),
    emptyOutDir: true
  },
  server: {
    // 绑定 IPv4，避免 Windows 下 localhost 解析到 ::1 时 EACCES
    host: '127.0.0.1',
    // 避开 Windows 保留端口段（netsh interface ipv4 show excludedportrange tcp），
    // 本机 5273–5372 / 5538–5637 被排除，dev 用 5387，预览端口在 preview.ts 用 5388
    port: 5387,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4839',
        changeOrigin: false
      }
    }
  }
})
