import {createApp} from 'vue'
import App from './App.vue'
import {router} from './router'
import './styles/workspace.css'

// An open tab may still reference lazy modules from a replaced build.
router.onError(async (error, to) => {
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src
  const target = new URL(to.fullPath, location.origin)
  if (entry?.startsWith(`${location.origin}/workspace-assets/assets/`) && target.origin === location.origin) {
    const response = await fetch(entry, {method: 'HEAD', cache: 'no-store'}).catch(() => undefined)
    if (response?.status === 404) {
      location.assign(target.href)
      return
    }
  }
  console.error(error)
})

createApp(App).use(router).mount('#app')
