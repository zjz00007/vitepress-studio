<script setup lang="ts">
/**
 * 富页脚面板：Logo、版权、ICP / 公安备案号与自定义链接。
 * 写 studio.config.features.footer，走全局 diff 保存流；未启用时只给「启用后可配置」说明。
 */
import { computed, ref } from 'vue'
import { NButton, NInput } from 'naive-ui'
import ImageManagerModal from '../ImageManagerModal.vue'
import PageSelectorModal from '../PageSelectorModal.vue'
import { ensureFeatures, markDirty, useStudio } from '../../store'
import { api } from '../../api'
import { useFeatureOn } from '../../composables/featureState'

const studio = useStudio()
const enabled = useFeatureOn('footer')
const footer = computed(() => studio.config.features?.footer)
const POLICE_ICON = 'https://www.sssi.cn/images/beian.png'

const logoShow = ref(false)
const linkShow = ref(false)
const linkIndex = ref(-1)

const logoSrc = computed(() => {
  const logo = footer.value?.logo
  if (!logo) return ''
  if (typeof logo === 'string') return logo
  return logo.src || (logo as { light?: string }).light || ''
})
const logoThumb = computed(() => {
  const src = logoSrc.value
  if (!src) return null
  if (/^(https?:|data:)/.test(src)) return src
  if (!src.startsWith('/') || src.startsWith('//')) return null
  return api.imageUrl('public' + src)
})

function ensureFooter() {
  const f = ensureFeatures()
  if (!f.footer) f.footer = {}
  return f.footer
}
function onLogoPicked(url: string): void {
  ensureFooter().logo = url
  markDirty()
}
function clearLogo(): void {
  const f = ensureFeatures()
  if (f.footer) delete f.footer.logo
  markDirty()
}
function setField(key: 'copyright' | 'icp' | 'policeCode', v: string): void {
  ensureFooter()[key] = v
  markDirty()
}
function addLink(): void {
  const f = ensureFooter()
  if (!Array.isArray(f.links)) f.links = []
  f.links.push({ text: '', link: '' })
  markDirty()
}
function removeLink(i: number): void {
  ensureFooter().links?.splice(i, 1)
  markDirty()
}
function setLink(i: number, key: 'text' | 'link', v: string): void {
  const l = ensureFooter().links?.[i]
  if (l) (l as Record<string, string>)[key] = v
  markDirty()
}
function clearLink(i: number): void {
  const l = ensureFooter().links?.[i]
  if (l) l.link = ''
  markDirty()
}
function openLinkPicker(i: number): void {
  linkIndex.value = i
  linkShow.value = true
}
function onLinkPicked(link: string): void {
  const l = ensureFooter().links?.[linkIndex.value]
  // 弹窗已返回完整链接（外链/相对路径原样），这里不再补前缀
  if (l) l.link = link
  linkIndex.value = -1
  markDirty()
}
</script>

<template>
  <div class="panel">
    <div v-if="!enabled" class="pre-enable">
      <strong>启用后可配置</strong>
      <p>页脚 Logo、版权文字、ICP / 公安备案号与自定义链接。启用后会自动隐藏 VitePress 原生页脚。</p>
    </div>
    <template v-else>
      <div class="sec-title">基础信息</div>
      <div class="setting-row">
        <label class="setting-label">页脚 Logo</label>
        <div class="setting-control">
          <button
            type="button"
            class="logo-tile"
            :class="{ filled: !!logoThumb }"
            title="从图片库选择"
            @click="logoShow = true"
          >
            <img v-if="logoThumb" :src="logoThumb" alt="页脚 Logo" />
            <span v-else>+</span>
          </button>
          <NButton v-if="logoSrc" size="tiny" quaternary type="error" @click="clearLogo">清除</NButton>
          <span v-else class="hint">留空则只显示文字信息</span>
        </div>
      </div>
      <div class="setting-row">
        <label class="setting-label">版权文字</label>
        <div class="setting-control">
          <NInput
            :value="footer?.copyright"
            size="small"
            placeholder="Copyright © {year} 你的公司"
            @update:value="(v: string) => setField('copyright', v)"
          />
        </div>
      </div>
      <div class="setting-row">
        <label class="setting-label">ICP 备案号</label>
        <div class="setting-control">
          <NInput
            :value="footer?.icp"
            size="small"
            placeholder="如 陕ICP备11006583号-1，自动链接备案官网"
            @update:value="(v: string) => setField('icp', v)"
          />
        </div>
      </div>
      <div class="setting-row">
        <label class="setting-label">公安备案号</label>
        <div class="setting-control">
          <NInput
            :value="footer?.policeCode"
            size="small"
            placeholder="如 陕公网安备 61040402000129 号"
            @update:value="(v: string) => setField('policeCode', v)"
          />
        </div>
      </div>
      <div v-if="footer?.icp || footer?.policeCode" class="beian-preview">
        <span class="beian-preview-label">备案信息预览</span>
        <span v-if="footer?.icp" class="beian-line">{{ footer.icp }}</span>
        <span v-if="footer?.policeCode" class="beian-line police">
          <img :src="POLICE_ICON" alt="公安备案" />
          {{ footer.policeCode }}
        </span>
      </div>

      <div class="sec-title">
        <span>页脚链接</span>
        <NButton size="tiny" text type="primary" @click="addLink">+ 添加链接</NButton>
      </div>
      <p v-if="!footer?.links?.length" class="hint">还没有页脚链接。</p>
      <div v-for="(l, i) in footer?.links ?? []" :key="i" class="setting-row">
        <label class="setting-label">链接 {{ i + 1 }}</label>
        <div class="setting-control footer-link-row">
          <NInput :value="l.text" size="small" placeholder="文字" @update:value="(v: string) => setLink(i, 'text', v)" />
          <span class="footer-link-input">
            <NInput
              :value="l.link"
              size="small"
              placeholder="链接（可留空，仅显示文字）"
              @update:value="(v: string) => setLink(i, 'link', v)"
            />
            <NButton size="tiny" @click="openLinkPicker(i)">{{ l.link ? '换页面' : '选页面' }}</NButton>
            <NButton v-if="l.link" size="tiny" quaternary @click="clearLink(i)">清除</NButton>
          </span>
          <NButton size="tiny" quaternary type="error" @click="removeLink(i)">×</NButton>
        </div>
      </div>
      <p class="hint footer-link-hint">「选页面」可选站内页面或自定义网址；链接留空时该条只显示文字。</p>
    </template>

    <ImageManagerModal v-model:show="logoShow" @insert="onLogoPicked" />
    <PageSelectorModal v-model:show="linkShow" @select="onLinkPicked" />
  </div>
</template>
