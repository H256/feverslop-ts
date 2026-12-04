<script setup lang="ts">
import {computed, nextTick, watch} from 'vue'
import {useRoute, useRouter} from 'vue-router'
import tasks from '../../../../docs/tasks.md?raw'
import guide from '../../../../docs/workspace-guide.md?raw'
import PageBar from '../../components/PageBar.vue'
import SegmentedControl from '../../components/SegmentedControl.vue'
import {guideBlocks} from '../../lib/guide'
import {slugOf} from '../../lib/help'
import {usePageTitle} from '../../services/chrome'
import GuideView from './GuideView'

/** The guide in the workspace (#1273): by task or page by page, the same files as in the repository. */
usePageTitle('Help', 'Workspace')
const route = useRoute(),
  router = useRouter()
const DOCS = {tasks: guideBlocks(tasks), guide: guideBlocks(guide)}
const doc = computed(() => (route.query.doc === 'guide' ? 'guide' : 'tasks'))
// the page bar has the title already
const blocks = computed(() => DOCS[doc.value].filter(b => !(b.type === 'heading' && b.level === 1)))
const contents = computed(() => blocks.value.flatMap(b => (b.type === 'heading' && b.level === 2 ? [{text: b.text, to: slugOf(b.text)}] : [])))
const TABS = [
  {value: 'tasks', label: 'By task'},
  {value: 'guide', label: 'Page by page'},
]
const show = (value: string) => router.push({path: '/help', query: {doc: value}})
watch(
  () => [route.hash, route.query.doc],
  async () => {
    await nextTick()
    const target = route.hash && document.getElementById(route.hash.slice(1))
    if (!target) return
    target.scrollIntoView({block: 'start'})
    target.focus({preventScroll: true})
  },
  {immediate: true},
)
</script>

<template>
  <div class="scrollpage view help-page">
    <PageBar title="Help">
      <SegmentedControl :model-value="doc" :options="TABS" label="Which guide" @update:model-value="show" />
    </PageBar>
    <nav class="contents" aria-label="Contents">
      <RouterLink v-for="entry in contents" :key="entry.to" class="link u-sans" :to="{path: '/help', query: {doc}, hash: `#${entry.to}`}">{{
        entry.text.replace(/[`*]/g, '')
      }}</RouterLink>
    </nav>
    <GuideView :key="doc" :blocks="blocks" :doc="doc" />
  </div>
</template>

<style scoped>
.contents {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
  max-width: 820px;
  margin-bottom: var(--space-4);
}
.help-page :deep(.guide) {
  max-width: 820px;
  line-height: 1.55;
}
.help-page :deep(.guide h3),
.help-page :deep(.guide h4) {
  margin: var(--space-6) 0 var(--space-2);
}
.help-page :deep(.guide img) {
  display: block;
  max-width: 100%;
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
}
.help-page :deep(.guide-table) {
  overflow-x: auto;
}
.help-page :deep(table) {
  border-collapse: collapse;
}
.help-page :deep(th),
.help-page :deep(td) {
  text-align: left;
  vertical-align: top;
  border: 1px solid var(--line);
  padding: var(--space-1) var(--space-2);
}
.help-page :deep(pre) {
  overflow-x: auto;
  background: var(--raised);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-m);
}
.help-page :deep(blockquote) {
  margin: var(--space-3) 0;
  border-left: 3px solid var(--stale);
  padding-left: var(--space-3);
}
.help-page :deep(li) {
  margin: var(--space-1) 0;
}
</style>
